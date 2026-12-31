package local.deepseek.sandbox;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.content.res.AssetManager;
import android.os.ParcelFileDescriptor;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.atomic.AtomicReference;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardOpenOption.*;
import static local.deepseek.sandbox.Commands.*;
import static local.deepseek.sandbox.RuntimeImage.*;

/** One guest at a time across Core IPC and the fixed, privileged diagnostic. */
final class Workspace {
    private static final AtomicReference<Request> ACTIVE=new AtomicReference<>();
    private static final int TRANSFER_LIMIT=8*1024*1024;
    static boolean reserve(Request job){return ACTIVE.compareAndSet(null,job);}
    static void release(Request job){ACTIVE.compareAndSet(job,null);}

    private static final class TransferError extends IOException {
        TransferError(String reason){super(reason);}
    }

    static Result execute(Context context,Request job,ParcelFileDescriptor input,ParcelFileDescriptor output,Progress progress) {
        try {
            job.check();
            progress.send("准备手机沙箱");
            Path base=directory(context.getFilesDir().toPath(),"linux");
            Path root=install(base,job.space,()->context.getAssets().open("rootfs.bin.gz",AssetManager.ACCESS_STREAMING),job::check);
            job.check();
            Path workspace=directory(directory(base,"spaces"),"w-"+job.space);
            Path temp=child(base,"proot-tmp");
            remove(temp);
            Files.createDirectory(temp);
            try {
                List<String> replacements=procFiles(temp);
                if(job.network)configureDns(context,temp,replacements);
                clearAttachment(workspace);
                if(input!=null) importFile(input,workspace,job);
                Path result=child(workspace,"result.bin");
                if(output!=null && Files.exists(result,NOFOLLOW_LINKS)){
                    // A cancelled job can leave an incomplete result. Keep it without
                    // exporting it or blocking the next command. Move the entry, not a link target.
                    Files.move(result,child(workspace,"previous-"+UUID.randomUUID()+".bin"),StandardCopyOption.ATOMIC_MOVE);
                }
                job.check();
                progress.send("正在执行 "+job.lang);
                File libs=new File(context.getApplicationInfo().nativeLibraryDir);
                Result reply=run(job,guest(job,libs,root.toFile(),workspace.toFile(),temp.toFile(),replacements));
                job.check();
                if(!Files.isDirectory(workspace,NOFOLLOW_LINKS))throw new TransferError("工作目录已变化");
                if(output!=null && "ok".equals(reply.status) && Files.exists(result,NOFOLLOW_LINKS)){
                    reply.resultBytes=exportFile(result,output,job);
                    reply.resultWritten=true;
                    Files.delete(result);
                }
                return reply;
            } finally {
                try{remove(temp);}finally{
                    if(job.space.startsWith("_diagnostic_") || job.space.startsWith("_check_"))remove(workspace);
                    else clearAttachment(workspace);
                }
            }
        } catch(TransferError e){
            return Result.failure(e.getMessage());
        } catch(Exception e){
            if(job.cancelled)return Result.cancelled();
            if(job.space.startsWith("_diagnostic_")){
                for(StackTraceElement line:e.getStackTrace())if(line.getClassName().startsWith("local.deepseek.sandbox.")){
                    return Result.failure("diagnostic "+e.getClass().getSimpleName()+" "+line.getFileName()+":"+line.getLineNumber());
                }
            }
            return Result.failure("工作区准备或执行失败 ("+e.getClass().getSimpleName()+")");
        }
    }
    interface Progress {void send(String state);}

    // musl reads resolv.conf rather than using Android's resolver. Refresh it on every job.
    private static void configureDns(Context context,Path temp,List<String> bindings) throws IOException {
        ConnectivityManager cm=context.getSystemService(ConnectivityManager.class);
        android.net.Network network=cm.getActiveNetwork();
        LinkProperties link=network==null?null:cm.getLinkProperties(network);
        StringBuilder conf=new StringBuilder();
        if(link!=null)for(java.net.InetAddress address:link.getDnsServers()){
            conf.append("nameserver ").append(address.getHostAddress()).append('\n');
        }
        Path path=child(temp,"resolv.conf");
        Files.write(path,conf.toString().getBytes(StandardCharsets.US_ASCII),CREATE_NEW,WRITE);
        bindings.add(path+":/etc/resolv.conf");
    }

    private static void clearAttachment(Path workspace) throws IOException {
        if(!Files.isDirectory(workspace,NOFOLLOW_LINKS))return;
        Path inbox=child(workspace,"inbox");
        if(!Files.isDirectory(inbox,NOFOLLOW_LINKS))return;
        Path input=child(inbox,"input");
        if(!Files.isDirectory(input,NOFOLLOW_LINKS))Files.deleteIfExists(input);
    }

    // Only regular files transmitted by the signed Core, never arbitrary paths or pipe endpoints.
    private static StructStat checkFd(ParcelFileDescriptor fd,int mode) throws TransferError {
        try {
            FileDescriptor raw=fd.getFileDescriptor();
            StructStat stat=Os.fstat(raw);
            int access=Os.fcntlInt(raw,OsConstants.F_GETFL,0)&OsConstants.O_ACCMODE;
            if(access!=mode || !OsConstants.S_ISREG(stat.st_mode))throw new TransferError("请传入独立的只读输入文件或只写输出文件");
            return stat;
        }catch(android.system.ErrnoException e){throw new TransferError("文件描述符无效");}
    }

    private static long copy(InputStream source,OutputStream dest,Request job) throws IOException {
        byte[] buf=new byte[32768];
        long bytes=0;
        int n;
        while((n=source.read(buf))!=-1){
            job.check();
            bytes+=n;
            if(bytes>TRANSFER_LIMIT)throw new TransferError("文件大小超过 8 MiB 上限");
            dest.write(buf,0,n);
        }
        return bytes;
    }
    private static void importFile(ParcelFileDescriptor fd,Path work,Request job) throws IOException {
        if(checkFd(fd,OsConstants.O_RDONLY).st_size>TRANSFER_LIMIT)throw new TransferError("输入文件超过 8 MiB");
        Path inbox=directory(work,"inbox");
        Path staging=Files.createTempFile(inbox,".incoming-",".tmp");
        try{
            try(FileInputStream in=new ParcelFileDescriptor.AutoCloseInputStream(fd);
                OutputStream out=Files.newOutputStream(staging,WRITE,TRUNCATE_EXISTING,NOFOLLOW_LINKS)){
                in.getChannel().position(0);
                copy(in,out,job);
            }
            Files.move(staging,child(inbox,"input"),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
        } finally { Files.deleteIfExists(staging); }
    }
    private static long exportFile(Path source,ParcelFileDescriptor fd,Request job) throws IOException {
        if(checkFd(fd,OsConstants.O_WRONLY).st_size!=0)throw new TransferError("输出必须是空的临时文件");
        if(!Files.isRegularFile(source,NOFOLLOW_LINKS))throw new TransferError("请生成常规文件 /workspace/result.bin，不能使用链接");
        try {
            // Reject links and special files even if the apparent filename is correct.
            FileDescriptor raw=Os.open(source.toString(),OsConstants.O_NOFOLLOW|OsConstants.O_CLOEXEC|
                OsConstants.O_NONBLOCK|OsConstants.O_RDONLY,0);
            try {
                StructStat st=Os.fstat(raw);
                if(!OsConstants.S_ISREG(st.st_mode)||st.st_nlink!=1)throw new TransferError("结果必须是独立常规文件");
                if(st.st_size>TRANSFER_LIMIT)throw new TransferError("输出文件超过 8 MiB");
                try(FileInputStream in=new FileInputStream(raw);
                    FileOutputStream out=new ParcelFileDescriptor.AutoCloseOutputStream(fd)){
                    out.getChannel().position(0);
                    long count=copy(in,out,job);
                    if(count!=st.st_size)throw new TransferError("结果文件大小发生变化");
                    out.getFD().sync();
                    return count;
                }
            } finally { if(raw.valid())Os.close(raw); }
        }catch(android.system.ErrnoException e){throw new TransferError("读写结果文件失败");}
    }
    // Android can hide these proc files. Only replace unreadable ones, as in Mika RootfsInstaller.
    private static List<String> procFiles(Path temp) throws IOException {
        List<String> args=new ArrayList<>();
        StringBuilder stat=new StringBuilder("cpu  0 0 0 0 0 0 0 0 0 0\n");
        for(int i=0;i<Runtime.getRuntime().availableProcessors();i++)stat.append("cpu").append(i).append(" 0 0 0 0 0 0 0 0 0 0\n");
        stat.append("intr 0\nctxt 0\nbtime 0\nprocesses 1\nprocs_running 1\nprocs_blocked 0\nsoftirq 0 0 0 0 0 0 0 0 0 0 0\n");
        for(String[] item:new String[][]{
            {"stat",stat.toString()},{"uptime","1.00 1.00\n"},{"loadavg","0.00 0.00 0.00 1/1 1\n"},
            {"version","Linux version "+System.getProperty("os.version")+" (astra) #1 SMP\n"},
            {"vmstat","nr_free_pages 0\npgpgin 0\npgpgout 0\npswpin 0\npswpout 0\n"}}){
            String proc="/proc/"+item[0];
            try(FileInputStream in=new FileInputStream(proc)){in.read();continue;}catch(IOException ignored){}
            Path file=child(temp,item[0]);
            Files.write(file,item[1].getBytes(StandardCharsets.UTF_8),CREATE_NEW,WRITE);
            args.add(file+":"+proc);
        }
        return args;
    }
}
