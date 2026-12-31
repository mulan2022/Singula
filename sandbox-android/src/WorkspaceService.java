package local.deepseek.sandbox;

import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.*;
import static local.deepseek.sandbox.Commands.*;

/** Signature-level binding plus sender UID and installed package verification on every message. */
public final class WorkspaceService extends Service {
    private static final String CORE="local.deepseek.chat";
    private Messenger endpoint;
    private volatile Request current;

    @Override public void onCreate(){
        super.onCreate();
        endpoint=new Messenger(new Handler(Looper.getMainLooper(),this::message));
    }
    @Override public IBinder onBind(Intent intent){return endpoint.getBinder();}
    @Override public boolean onUnbind(Intent intent){cancel();return false;}
    @Override public void onDestroy(){cancel();super.onDestroy();}
    private void cancel(){Request req=current;if(req!=null)req.cancelled=true;}

    private boolean authorized(int uid){
        try {
            PackageManager pm=getPackageManager();
            return uid>=0 && pm.getPackageUid(CORE,0)==uid &&
                pm.checkSignatures(getPackageName(),CORE)==PackageManager.SIGNATURE_MATCH;
        }catch(PackageManager.NameNotFoundException|SecurityException e){return false;}
    }
    private static void close(ParcelFileDescriptor fd){
        if(fd!=null)try{fd.close();}catch(Exception ignored){}
    }
    private boolean message(Message m){
        if(!authorized(m.sendingUid)||m.replyTo==null)return true;
        Messenger client=m.replyTo;
        String id="";
        ParcelFileDescriptor input=null,output=null;
        try {
            Bundle b=m.getData();
            id=b.getString("id","");
            input=b.getParcelable("inputFd");
            output=b.getParcelable("outputFd");
            if(!validId(id)) throw new IllegalArgumentException();
            if(m.what==2){
                Request req=current;
                if(req!=null && req.id.equals(id))req.cancelled=true;
                return true;
            }
            if(m.what!=1)throw new IllegalArgumentException();
            Request job=new Request(id,b.getString("space"),b.getString("lang"),b.getString("code"),
                    b.getInt("timeout",20),b.getBoolean("network",false));
            if(job.space.startsWith("_diagnostic_"))throw new IllegalArgumentException();
            if(!Workspace.reserve(job)){
                respond(client,id,4,new Result("busy","工作区正在运行其他任务",-1,false));
                return true;
            }
            current=job;
            ParcelFileDescriptor in=input,out=output;
            try {
                new Thread(()->runTask(job,client,in,out),"singula-linux-job").start();
            } catch(RuntimeException ex){
                current=null;
                Workspace.release(job);
                throw ex;
            }
            input=output=null;
        } catch(RuntimeException ex){
            respond(client,validId(id)?id:"",4,Result.failure("工作区参数无效"));
        } finally{close(input);close(output);}
        return true;
    }
    private void runTask(Request job,Messenger client,ParcelFileDescriptor in,ParcelFileDescriptor out){
        IBinder peer=client.getBinder();
        IBinder.DeathRecipient stop=()->job.cancelled=true;
        Result result;
        boolean linked=false;
        try {
            peer.linkToDeath(stop,0);linked=true;
            result=Workspace.execute(this,job,in,out,state->{
                if(!respond(client,job.id,3,new Result("progress",state,-1,false)))job.cancelled=true;
            });
        } catch(RemoteException ex){
            result=Result.cancelled();
        } finally {
            close(in);close(out);
            current=null;
            Workspace.release(job);
            if(linked)try{peer.unlinkToDeath(stop,0);}catch(RuntimeException ignored){}
        }
        respond(client,job.id,4,result);
    }
    private boolean respond(Messenger to,String id,int what,Result result){
        Bundle b=new Bundle();
        b.putString("id",id);b.putString("status",result.status);b.putString("output",result.output);
        b.putBoolean("truncated",result.truncated);b.putInt("exit",result.exit);
        b.putLong("resultBytes",result.resultBytes);
        b.putBoolean("resultWritten",result.resultWritten);
        Message m=Message.obtain(null,what);
        m.setData(b);
        try {to.send(m);return true;}catch(RemoteException ex){return false;}
    }
}
