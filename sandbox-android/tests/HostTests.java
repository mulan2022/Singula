package local.deepseek.sandbox;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import static local.deepseek.sandbox.Commands.*;
import static local.deepseek.sandbox.RuntimeImage.*;

public class HostTests {
    static void check(boolean yes){if(!yes)throw new AssertionError();}
    interface Attempt { void run() throws Exception; }
    static void rejects(Attempt code)throws Exception{
        try{code.run();throw new AssertionError("accepted");}
        catch(IllegalArgumentException|IOException expected){}
    }
    public static void main(String[] args)throws Exception{
        if(args.length>0){
            if("loud".equals(args[0]))for(int i=0;i<50;i++)System.out.write(new byte[16384]);
            if("block".equals(args[0]))Thread.sleep(20000);
            return;
        }
        for(String invalid:new String[]{"",".","a.b","../b","a:b","a /b","x\ny","a\\b",new String(new char[65]).replace('\0','z')}){
            check(!validId(invalid));
        }
        for(String unsafe:new String[]{"","/root","../private","a/./b","a//b","foo\\bar","a/.."})
            rejects(()->child(Paths.get("base"),unsafe));
        rejects(()->new Request("ok","space","python","",5));
        rejects(()->new Request("ok","space","sh","nul\0byte",5));
        rejects(()->new Request("ok","space","other","echo hi",5));
        rejects(()->new Request("ok","space","sh","echo hi",61));
        rejects(()->new Request("ok","space","node",new String(new char[12000]).replace('\0','界'),1));
        Request req=new Request("1","space-A","node","console.log('ok');",2);
        ProcessBuilder pb=guest(req,new File("libs"),new File("root"),new File("work"),new File("tmp"),Collections.emptyList());
        List<String> a=pb.command();
        check(a.get(a.indexOf("--net")+1).equals("off"));
        Request online=new Request("2","space-A","node","console.log('ok');",2,true);
        List<String> net=guest(online,new File("libs"),new File("root"),new File("work"),new File("tmp"),Collections.emptyList()).command();
        check(net.get(net.indexOf("--net")+1).equals("on"));
        check(a.get(a.size()-1).equals(req.code));
        check(a.contains("work:/workspace")&&!a.contains("/dev")&&!a.contains("/sdcard")&&!a.contains("/data"));
        check(pb.environment().keySet().equals(new HashSet<>(Arrays.asList("PROOT_LOADER","PROOT_TMP_DIR","HOME","PATH","TMPDIR","LANG","TZ"))));
        Path parent=Files.createTempDirectory(Paths.get(System.getProperty("java.io.tmpdir")),"check-");
        try{
            Path sandbox=directory(parent,"private");
            Path marker=Files.createFile(child(parent,"preserve"));
            Path folder=directory(sandbox,"unpacking");
            rejects(()->extract(folder,new ByteArrayInputStream(new byte[]{0,1,2,3}),()->{}));
            Files.createDirectory(child(folder,"nested"));
            remove(sandbox);
            check(Files.exists(marker)&&!Files.exists(sandbox));
        }finally{remove(parent);}
        Result verbose=run(req,sub("loud"));
        check(verbose.exit==0 && verbose.output.length()==LIMIT && verbose.truncated);
        new Thread(()->{try{Thread.sleep(300);}catch(Exception ignored){}req.cancelled=true;}).start();
        Result stopped=run(req,sub("block"));
        check(stopped.status.equals("cancelled"));
        rejects(()->run(req,sub("block")));
        System.out.println("PASS request validation, paths, restricted argv/environment, output cap, cancellation and cleanup");
    }
    static ProcessBuilder sub(String arg){
        return new ProcessBuilder(System.getProperty("java.home")+"/bin/java","-XX:-UsePerfData",
            "-cp",System.getProperty("java.class.path"),HostTests.class.getName(),arg).redirectErrorStream(true);
    }
}
