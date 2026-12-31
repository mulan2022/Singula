package local.deepseek.sandbox;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.view.View;
import android.widget.*;

/** A user-visible start for phones that restrict starting other apps in the background.
 * No intent arguments, script execution, permissions or automatic navigation. */
public final class WorkspaceHome extends Activity {
    private static final String CORE="local.deepseek.chat";
    private static final int PAPER=0xfff3f7f5, INK=0xff183431, MUTE=0xff455f5a, TEAL=0xff126554;
    private LinearLayout page;
    private TextView note;
    private Button open;

    private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    private TextView line(String text,int size,int color,int gap,boolean bold){
        TextView view=new TextView(this);
        view.setText(text);view.setTextSize(size);view.setTextColor(color);
        if(bold)view.setTypeface(Typeface.DEFAULT_BOLD);
        view.setLineSpacing(dp(4),1);view.setPadding(0,dp(gap),0,0);
        page.addView(view,-1,-2);
        return view;
    }
    private boolean trusted(){
        return getPackageManager().checkSignatures(getPackageName(),CORE)==PackageManager.SIGNATURE_MATCH;
    }
    @Override protected void onCreate(Bundle state){
        super.onCreate(state);
        getWindow().setStatusBarColor(PAPER);getWindow().setNavigationBarColor(PAPER);
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR|View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        ScrollView body=new ScrollView(this);body.setBackgroundColor(PAPER);
        page=new LinearLayout(this);page.setOrientation(LinearLayout.VERTICAL);
        page.setPadding(dp(25),dp(42),dp(25),dp(48));body.addView(page,-1,-2);
        if(android.os.Build.VERSION.SDK_INT>=35)body.setOnApplyWindowInsetsListener((v,i)->{
            android.graphics.Insets bars=i.getInsets(android.view.WindowInsets.Type.systemBars()|
                android.view.WindowInsets.Type.displayCutout());
            v.setPadding(bars.left,bars.top,bars.right,bars.bottom);return i;
        });
        line("SINGULA    /    LINUX",13,TEAL,0,true);
        line("手机工作区已打开",27,INK,16,true);
        line("Python   ·   Node.js   ·   Shell",16,TEAL,6,false);
        line("第一次使用",17,INK,36,true);
        line("在 Singula 的「设置 → 手机工具」中开启「手机沙箱」。需要访问网络时，再开启「沙箱联网」。",16,MUTE,8,false);
        line("手机提示连接失败时",17,INK,25,true);
        line("系统可能已回收工作区。重新打开这个页面，再回到 Singula重试。",16,MUTE,8,false);
        note=line("",14,MUTE,26,false);
        open=new Button(this);open.setText("打开 Singula");open.setTextColor(0xffffffff);open.setTextSize(17);
        GradientDrawable shape=new GradientDrawable();shape.setColor(TEAL);shape.setCornerRadius(dp(15));
        open.setBackground(new android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(0x33ffffff),shape,null));
        LinearLayout.LayoutParams lp=new LinearLayout.LayoutParams(-1,dp(54));lp.topMargin=dp(18);
        page.addView(open,lp);
        open.setOnClickListener(v->{
            if(!trusted()){refresh();return;}
            try{
                Intent home=Intent.makeMainActivity(new android.content.ComponentName(CORE,CORE+".MainActivity"));
                startActivity(home.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            }catch(android.content.ActivityNotFoundException|SecurityException e){
                note.setText("请从手机桌面打开 Singula。");
            }
        });
        setContentView(body);
    }
    private void refresh(){
        boolean ok=trusted();
        note.setText(ok?"脚本输出会交给当前模型。开启联网后，脚本可向外部发送工作区数据。":"未找到签名匹配的 Singula，请检查安装版本。");
        open.setEnabled(ok);open.setAlpha(ok?1f:0.5f);
    }
    @Override protected void onResume(){super.onResume();refresh();}
}
