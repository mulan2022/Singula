package local.deepseek.sandbox;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.util.Log;

/** Only privileged callers can query the fixed test outcome. Never receives code or paths. */
public final class SelfTestStatus extends ContentProvider {
    private static final String PREF="self_test";
    static void record(Context app,String text,boolean reset){
        android.content.SharedPreferences state=app.getSharedPreferences(PREF,Context.MODE_PRIVATE);
        String next=reset?text:state.getString("result","")+" | "+text;
        state.edit().putString("result",next).commit();
        if(text.startsWith("FAIL"))Log.e("SingulaSandbox",text);
        else Log.w("SingulaSandbox",text);
    }
    @Override public boolean onCreate(){return true;}
    @Override public Cursor query(Uri uri,String[] projection,String selection,String[] args,String order){
        if(!"/selftest".equals(uri.getPath()))throw new IllegalArgumentException();
        String text=getContext().getSharedPreferences(PREF,Context.MODE_PRIVATE).getString("result","NO_TEST");
        if(text.length()>1024||!text.matches("[a-zA-Z0-9 ._#=|:-]+"))text="INVALID";
        MatrixCursor result=new MatrixCursor(new String[]{"status"});
        result.addRow(new Object[]{text});
        return result;
    }
    @Override public String getType(Uri uri){return "text/plain";}
    @Override public Uri insert(Uri uri,ContentValues values){throw new UnsupportedOperationException();}
    @Override public int update(Uri uri,ContentValues values,String s,String[] a){throw new UnsupportedOperationException();}
    @Override public int delete(Uri uri,String s,String[] a){throw new UnsupportedOperationException();}
}
