package local.deepseek.sandbox;

import android.app.Activity;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.widget.TextView;
import java.io.*;
import java.nio.file.*;
import java.util.UUID;
import static local.deepseek.sandbox.Commands.*;

/** DUMP-protected synthetic tests. Optional fixed DNS lookup, no user-provided code or production workspaces. */
public final class SelfTestActivity extends Activity {
    private static final String SPACE="_diagnostic_local";
    private TextView message;
    private void note(String line){
        SelfTestStatus.record(this,line,line.startsWith("BEGIN"));
        runOnUiThread(()->message.append(line+"\n"));
    }
    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        message=new TextView(this);message.setPadding(40,60,40,40);message.setTextSize(17);
        setContentView(message);
        if(state!=null){finish();return;}
        new Thread(this::test,"singula-sandbox-selftest").start();
    }
    private boolean probe(String name,String lang,String code,String expected,boolean transfer) throws Exception {
        Request req=new Request(UUID.randomUUID().toString(),SPACE,lang,code,name.equals("timeout")?1:45,
                name.equals("http") || name.equals("websocket") || name.equals("dns"));
        if(!Workspace.reserve(req)){note("FAIL busy");return false;}
        try{
            if(name.equals("cancel"))new Thread(()->{
                try{Thread.sleep(500);}catch(InterruptedException ignored){}
                req.cancelled=true;
            }).start();
            File a=File.createTempFile("input",".txt",getCacheDir()),b=File.createTempFile("output",".bin",getCacheDir());
            try {
                Files.write(a.toPath(),new byte[]{7,8,9});
                try(ParcelFileDescriptor in=transfer?ParcelFileDescriptor.open(a,ParcelFileDescriptor.MODE_READ_ONLY):null;
                    ParcelFileDescriptor out=transfer?ParcelFileDescriptor.open(b,ParcelFileDescriptor.MODE_WRITE_ONLY):null){
                    Result r=Workspace.execute(this,req,in,out,s->{});
                    boolean ok=expected.equals(r.status)
                        && (!"ok".equals(expected)||r.output.contains("ASTRA_PASS"))
                        && (!transfer||(r.resultWritten&&r.resultBytes==3&&java.util.Arrays.equals(Files.readAllBytes(b.toPath()),new byte[]{9,8,7})));
                    note((ok?"PASS ":"FAIL ")+name+" status="+r.status+" exit="+r.exit);
                    if(!ok){
                        // No raw command, path, output or guest content goes to logcat.
                        String reason=r.output.contains("network isolation unavailable")?"offline_filter":
                          r.output.contains("proot error")?"proot":r.output.contains("mikarun:")?"launcher":
                          r.output.contains("ModuleNotFoundError")?"package":r.output.contains("IOException")?"io":"unexpected";
                        note("failure "+reason);
                        if(r.output.matches("diagnostic [A-Za-z]+Exception [A-Za-z]+[.]java:[0-9]+"))note(r.output);
                    }
                    return ok;
                }
            } finally {a.delete();b.delete();}
        }finally{Workspace.release(req);}
    }
    private void test(){
        note("BEGIN workspace");
        try{
            boolean ok=probe("shell","sh","test \"$PWD\" = /workspace && echo ASTRA_PASS","ok",false)
                && probe("python","python","import os,pypdf,openpyxl\nassert os.getcwd()=='/workspace'\n"
                    +"open('result.bin','wb').write(open('inbox/input','rb').read()[::-1])\nprint('ASTRA_PASS')","ok",true)
                && probe("offline","python","import socket\ntry: socket.socket(socket.AF_INET,socket.SOCK_STREAM)\n"
                    +"except OSError: print('ASTRA_PASS')\nelse: raise Exception('socket allowed')","ok",false)
                && probe("http","python","import requests,threading,ssl\nfrom http.server import HTTPServer,BaseHTTPRequestHandler\n"
                    +"assert ssl.create_default_context().get_ca_certs()\n"
                    +"class Echo(BaseHTTPRequestHandler):\n def do_GET(self):\n  self.send_response(200)\n  self.end_headers()\n"
                    +"  self.wfile.write(self.headers['X-Test'].encode()+self.rfile.read(int(self.headers.get('Content-Length',0))))\n"
                    +" do_POST=do_GET\ns=HTTPServer(('127.0.0.1',0),Echo)\nthreading.Thread(target=s.serve_forever,daemon=True).start()\n"
                    +"u='http://127.0.0.1:'+str(s.server_port)\nh={'X-Test':'check'}\nassert requests.get(u,headers=h,timeout=3).text=='check'\n"
                    +"assert requests.post(u,data='-ok',headers=h,timeout=3).text=='check-ok'\nprint('ASTRA_PASS')","ok",false)
                && probe("websocket","node","const srv=require('http').createServer();srv.on('upgrade',(req,s)=>{"
                    +"const key=require('crypto').createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');"
                    +"s.write('HTTP/1.1 101 Switching Protocols\\r\\nConnection: Upgrade\\r\\nUpgrade: websocket\\r\\nSec-WebSocket-Accept: '+key+'\\r\\n\\r\\n');"
                    +"s.once('data',()=>s.write(Buffer.from([129,2,79,75]))) });"
                    +"srv.listen(0,'127.0.0.1',()=>{const ws=new WebSocket('ws://127.0.0.1:'+srv.address().port);"
                    +"ws.onopen=()=>ws.send('test');ws.onmessage=e=>{if(e.data==='OK')console.log('ASTRA_PASS');process.exit(0)}});","ok",false)
                && probe("node","node","console.log('ASTRA_PASS')","ok",false)
                && probe("pdf_xlsx","python","from io import BytesIO\nfrom reportlab.pdfgen.canvas import Canvas\n"
                    +"from pypdf import PdfReader\nfrom openpyxl import Workbook,load_workbook\n"
                    +"pdf=BytesIO()\nc=Canvas(pdf)\nc.drawString(50,710,'ItemA 25')\nc.drawString(50,690,'ItemB 38')\nc.save()\n"
                    +"text=PdfReader(pdf).pages[0].extract_text()\nbook=Workbook()\nbook.active.append(['项目','数量'])\n"
                    +"for row in text.splitlines():\n if row.strip():\n  label,qty=row.split(); book.active.append([label,int(qty)])\n"
                    +"xlsx=BytesIO()\nbook.save(xlsx)\nsheet=load_workbook(xlsx).active\n"
                    +"assert sheet['A1'].value=='项目' and sheet.max_row==3 and sheet['B2'].value+sheet['B3'].value==63\n"
                    +"print('ASTRA_PASS')","ok",false)
                && probe("timeout","sh","sleep 30","timeout",false)
                && probe("cancel","sh","sleep 30","cancelled",false)
                && probe("recovery","sh","echo ASTRA_PASS","ok",false);
            if (ok && getIntent().getBooleanExtra("checkDns",false)) {
                ok=probe("dns","python","import socket\nassert socket.getaddrinfo('example.org',443)\nprint('ASTRA_PASS')","ok",false);
            }
            note(ok?"PASS all":"FAIL suite");
        }catch(Exception e){note("FAIL "+e.getClass().getSimpleName());}
        runOnUiThread(this::finish);
    }
}
