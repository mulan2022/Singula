package local.deepseek.sandbox;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.zip.GZIPInputStream;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

/** Loads the verified, re-packed rootfs from the signed APK. Creates links last. */
final class RuntimeImage {
    static final int COUNT=9346;
    static final long BYTES=245156147L;
    static final String VERSION="7b1a5d5e3361-v1";
    interface Check { void run() throws IOException; }

    static Path child(Path dir,String rel) throws IOException {
        for (String part:rel.split("/",-1)) {
            if (part.isEmpty() || part.equals(".") || part.equals("..") || part.indexOf('\\')>=0 || part.indexOf('\0')>=0)
                throw new IOException("invalid image path");
        }
        Path out=dir.resolve(rel).normalize();
        if (!out.startsWith(dir) || out.equals(dir)) throw new IOException("invalid image path");
        return out;
    }
    static Path directory(Path parent,String name) throws IOException {
        Path dir=child(parent,name);
        if (!Files.exists(dir,NOFOLLOW_LINKS)) Files.createDirectory(dir);
        if (!Files.isDirectory(dir,NOFOLLOW_LINKS)) throw new IOException("invalid directory");
        return dir;
    }
    static void remove(Path dir) throws IOException {
        if (!Files.exists(dir,NOFOLLOW_LINKS)) return;
        Files.walkFileTree(dir,new SimpleFileVisitor<Path>(){
            @Override public FileVisitResult visitFile(Path p,BasicFileAttributes attr) throws IOException {
                Files.delete(p);
                return FileVisitResult.CONTINUE;
            }
            @Override public FileVisitResult postVisitDirectory(Path p,IOException error) throws IOException {
                if (error!=null) throw error;
                Files.delete(p);
                return FileVisitResult.CONTINUE;
            }
        });
    }
    private static String field(DataInputStream in) throws IOException {
        int size=in.readUnsignedShort();
        if (size==0 || size>4096) throw new IOException("bad image field length");
        byte[] data=new byte[size];
        in.readFully(data);
        return new String(data,StandardCharsets.UTF_8);
    }

    // Only called with a new empty directory under the app's private files path.
    static void extract(Path root,InputStream compressed,Check check) throws IOException {
        int entries=0;
        long total=0;
        byte[] buf=new byte[65536];
        boolean links=false;
        try(DataInputStream in=new DataInputStream(new BufferedInputStream(new GZIPInputStream(compressed,65536),65536))){
            byte[] magic=new byte[8];
            in.readFully(magic);
            if (!"ASTRA001".equals(new String(magic,StandardCharsets.US_ASCII))) throw new IOException("invalid image");
            while (true) {
                int tag=in.readUnsignedByte();
                if (tag=='E') break;
                check.run();
                if (++entries>COUNT || (links && tag!='S')) throw new IOException("invalid image records");
                Path out=child(root,field(in));
                // No archive links exist while creating directories or ordinary files.
                if (tag=='S') {
                    links=true;
                    for(Path p=out.getParent();!p.equals(root);p=p.getParent())
                        if(!Files.isDirectory(p,NOFOLLOW_LINKS)) throw new IOException("unsafe image link");
                    Files.createSymbolicLink(out,Paths.get(field(in)));
                    continue;
                }
                Files.createDirectories(out.getParent());
                if (tag=='D') {
                    Files.createDirectories(out);
                } else if (tag=='H') {
                    Path src=child(root,field(in));
                    if (!Files.isRegularFile(src,NOFOLLOW_LINKS)) throw new IOException("invalid hardlink");
                    // The image's hardlinks are aliases. Copy to support filesystems forbidding link().
                    Files.copy(src,out);
                    if (src.toFile().canExecute() && !out.toFile().setExecutable(true,true)) throw new IOException("chmod failed");
                } else if (tag=='X' || tag=='F') {
                    int size=in.readInt();
                    total+=size;
                    if (size<0 || total>BYTES) throw new IOException("bad image size");
                    try(OutputStream dest=Files.newOutputStream(out,StandardOpenOption.CREATE_NEW,StandardOpenOption.WRITE)) {
                        while(size>0){
                            check.run();
                            int n=Math.min(size,buf.length);
                            in.readFully(buf,0,n);
                            dest.write(buf,0,n);
                            size-=n;
                        }
                    }
                    if(tag=='X' && !out.toFile().setExecutable(true,true)) throw new IOException("chmod failed");
                } else throw new IOException("invalid image tag");
            }
            if(entries!=COUNT || total!=BYTES || in.read()!=-1) throw new IOException("incomplete image");
        }
        Path dev=directory(root,"dev");
        for(int i=0;i<4;i++){
            String name=new String[]{"fd","stdin","stdout","stderr"}[i];
            String target="/proc/self/fd"+(i==0?"":"/"+(i-1));
            Files.createSymbolicLink(child(dev,name),Paths.get(target));
        }
        for(String name:new String[]{"workspace","tmp","root","proc","sys"}) directory(root,name);
    }

    // Only one guest root stays installed. Switching spaces discards the previous guest
    // and /tmp. Documents persist in a separate per-space workspace.
    static Path install(Path base,String space,Source asset,Check check) throws IOException {
        Path current=child(base,"rootfs");
        Path marker=child(base,"ready-"+VERSION+"-"+space);
        if(Files.isRegularFile(marker,NOFOLLOW_LINKS) && Files.isDirectory(current,NOFOLLOW_LINKS)) return current;
        try(DirectoryStream<Path> files=Files.newDirectoryStream(base,"ready-*")) {
            for(Path old:files) Files.delete(old);
        }
        remove(current);
        Path staging=child(base,"unpacking");
        remove(staging);
        if(base.toFile().getUsableSpace()<BYTES+(96L<<20))throw new IOException("not enough space");
        Files.createDirectory(staging);
        try(InputStream image=asset.open()) {
            extract(staging,image,check);
            check.run();
            Files.move(staging,current,StandardCopyOption.ATOMIC_MOVE);
            Files.createFile(marker);
        } finally {remove(staging);}
        return current;
    }
    interface Source {InputStream open() throws IOException;}
}
