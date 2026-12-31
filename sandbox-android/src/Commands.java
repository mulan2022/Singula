package local.deepseek.sandbox;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.TimeUnit;

/**
 * Launch scheme documented by Mika (e128399, Apache 2.0).
 * No shell wrapper around user arguments, no inherited environment, no bridge.
 */
final class Commands {
    static final int LIMIT=32768;
    static final class Request {
        final String id,space,lang,code;
        final int timeout;
        final boolean network;
        volatile boolean cancelled;
        Request(String id,String space,String lang,String code,int timeout) {
            this(id,space,lang,code,timeout,false);
        }
        Request(String id,String space,String lang,String code,int timeout,boolean network) {
            this.network=network;
            this.id=id;this.space=space;this.lang=lang;this.code=code;this.timeout=timeout;
            if(!validId(id)||!validId(space)||!("python".equals(lang)||"node".equals(lang)||"sh".equals(lang))
                ||code==null||code.isEmpty()||code.length()>LIMIT||code.indexOf(0)>=0
                ||code.getBytes(StandardCharsets.UTF_8).length>LIMIT||timeout<1||timeout>60)
                throw new IllegalArgumentException("invalid request");
        }
        void check() throws InterruptedIOException {
            if(cancelled)throw new InterruptedIOException("cancelled");
        }
    }
    static boolean validId(String id){return id!=null&&id.matches("[a-zA-Z0-9_-]{1,64}");}
    static final class Result {
        final String status,output;
        final int exit;
        final boolean truncated;
        long resultBytes;
        boolean resultWritten;
        Result(String status,String output,int exit,boolean truncated) {
            this.status=status;this.output=output;this.exit=exit;this.truncated=truncated;
        }
        static Result failure(String text){return new Result("error",text,-1,false);}
        static Result cancelled(){return new Result("cancelled","已取消",-1,false);}
    }

    static ProcessBuilder guest(Request req,File nativeDir,File root,File workspace,File tmp,List<String> standins){
        List<String> argv=new ArrayList<>(Arrays.asList(
            new File(nativeDir,"libmikarun.so").getPath(),
            "--timeout",Integer.toString(req.timeout),"--net",req.network?"on":"off","--max-file-mb","32","--max-procs","64","--",
            new File(nativeDir,"libproot.so").getPath(),"--kill-on-exit","--link2symlink","-0","-r",root.getPath()));
        for(String dev:new String[]{"/dev/null","/dev/zero","/dev/random","/dev/urandom"})
            if(new File(dev).exists())Collections.addAll(argv,"-b",dev);
        Collections.addAll(argv,"-b","/proc","-b","/sys");
        for(String path:standins)Collections.addAll(argv,"-b",path);
        Collections.addAll(argv,"-b",workspace.getPath()+":/workspace","-w","/workspace");
        switch(req.lang){
            case "python":Collections.addAll(argv,"/usr/bin/python3","-B","-c",req.code);break;
            case "node":Collections.addAll(argv,"/usr/bin/node","-e",req.code);break;
            case "sh":Collections.addAll(argv,"/bin/sh","-c",req.code);break;
            default:throw new IllegalArgumentException("unknown interpreter");
        }
        ProcessBuilder builder=new ProcessBuilder(argv).directory(tmp).redirectErrorStream(true);
        Map<String,String> env=builder.environment();
        env.clear();
        env.put("PROOT_LOADER",new File(nativeDir,"libproot_loader.so").getPath());
        env.put("PROOT_TMP_DIR",tmp.getPath());
        env.put("HOME","/root");
        env.put("PATH","/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
        env.put("TMPDIR","/tmp");
        env.put("LANG","C.UTF-8");
        env.put("TZ",TimeZone.getDefault().getID());
        return builder;
    }

    static final class Collector {
        final ByteArrayOutputStream output=new ByteArrayOutputStream();
        volatile boolean truncated,failed;
        void read(InputStream in) {
            byte[] buf=new byte[8192];
            try(InputStream pipe=in){
                int n;
                while((n=pipe.read(buf))!=-1){
                    int keep=Math.min(n,LIMIT-output.size());
                    output.write(buf,0,keep);
                    if(keep<n)truncated=true;
                }
            } catch(IOException e) {failed=true;}
        }
    }

    // Keep draining even after reaching the response limit. A full pipe must not stall the launcher.
    static Result run(Request req,ProcessBuilder builder) throws IOException,InterruptedException {
        req.check();
        Process proc=builder.start();
        Collector data=new Collector();
        Thread reader=new Thread(()->data.read(proc.getInputStream()),"singula-command-output");
        reader.setDaemon(true);
        try {
            reader.start();
            proc.getOutputStream().close();
            long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(req.timeout+12);
            boolean timedOut=false;
            while(!proc.waitFor(100,TimeUnit.MILLISECONDS)){
                if(req.cancelled || System.nanoTime()>=deadline){
                    timedOut=!req.cancelled;
                    // Give the supervisor time to terminate and reap its entire process group.
                    proc.destroy();
                    if(!proc.waitFor(6,TimeUnit.SECONDS))proc.destroyForcibly();
                    if(!proc.waitFor(3,TimeUnit.SECONDS))throw new IOException("launcher not reaped");
                    break;
                }
            }
            reader.join(1500);
            if(req.cancelled)return Result.cancelled();
            int code=proc.exitValue();
            if(timedOut||code==124)return new Result("timeout","执行超过时限",code,data.truncated);
            if(reader.isAlive()||data.failed)return Result.failure("子进程输出中断");
            String output=new String(data.output.toByteArray(),StandardCharsets.UTF_8);
            return new Result(code==0?"ok":"error",output,code,data.truncated);
        } finally {
            if(proc.isAlive())proc.destroyForcibly();
        }
    }
}
