package com.modernpharmacy.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.UUID;

/**
 * Narrow content-URI provider for temporary prescription camera output.
 * Files live only in the app cache; no arbitrary filesystem path is accepted.
 */
public final class PrescriptionFileProvider extends ContentProvider {
    public static final String AUTHORITY = "com.modernpharmacy.app.prescription-files";
    private static final String CAMERA_DIRECTORY = "prescription-camera";

    public static Uri createCameraUri(Context context) throws IOException {
        File directory = new File(context.getCacheDir(), CAMERA_DIRECTORY);
        if (!directory.exists() && !directory.mkdirs()) {
            throw new IOException("Unable to create the private camera cache.");
        }
        cleanupExpired(directory);
        File target = new File(directory, UUID.randomUUID().toString() + ".jpg");
        if (!target.createNewFile()) throw new IOException("Unable to allocate camera output.");
        return new Uri.Builder().scheme("content").authority(AUTHORITY)
                .appendPath("camera").appendPath(target.getName()).build();
    }

    public static void clearCameraCache(Context context) {
        File directory = new File(context.getCacheDir(), CAMERA_DIRECTORY);
        File[] children = directory.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child.isFile() && child.getName().matches("[0-9a-fA-F-]{36}\\.jpg")) {
                // Only provider-generated JPEGs inside the app-private cache are eligible.
                child.delete();
            }
        }
    }

    private static void cleanupExpired(File directory) {
        File[] children = directory.listFiles();
        if (children == null) return;
        long expiry = System.currentTimeMillis() - 24L * 60L * 60L * 1000L;
        for (File child : children) {
            if (child.isFile() && child.getName().matches("[0-9a-fA-F-]{36}\\.jpg") &&
                    child.lastModified() > 0 && child.lastModified() < expiry) {
                child.delete();
            }
        }
    }

    @Override public boolean onCreate() { return getContext() != null; }

    private File resolve(Uri uri) throws FileNotFoundException {
        if (uri == null || !"content".equals(uri.getScheme()) ||
                !AUTHORITY.equals(uri.getAuthority())) {
            throw new FileNotFoundException("Invalid prescription content URI.");
        }
        java.util.List<String> segments = uri.getPathSegments();
        if (segments.size() != 2 || !"camera".equals(segments.get(0)) ||
                !segments.get(1).matches("[0-9a-fA-F-]{36}\\.jpg")) {
            throw new FileNotFoundException("Invalid prescription camera path.");
        }
        File root = new File(getContext().getCacheDir(), CAMERA_DIRECTORY);
        File file = new File(root, segments.get(1));
        try {
            String rootPath = root.getCanonicalPath() + File.separator;
            String filePath = file.getCanonicalPath();
            if (!filePath.startsWith(rootPath)) throw new FileNotFoundException("Path is outside the camera cache.");
        } catch (IOException invalid) {
            throw new FileNotFoundException("Invalid prescription camera path.");
        }
        return file;
    }

    @Override public String getType(Uri uri) {
        try { resolve(uri); return "image/jpeg"; }
        catch (FileNotFoundException invalid) { return null; }
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection,
                                  String[] selectionArgs, String sortOrder) {
        try {
            File file = resolve(uri);
            String[] columns = projection == null
                    ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}
                    : projection;
            MatrixCursor cursor = new MatrixCursor(columns, 1);
            Object[] values = new Object[columns.length];
            for (int i = 0; i < columns.length; i++) {
                if (OpenableColumns.DISPLAY_NAME.equals(columns[i])) values[i] = file.getName();
                else if (OpenableColumns.SIZE.equals(columns[i])) values[i] = file.exists() ? file.length() : 0L;
            }
            cursor.addRow(values);
            return cursor;
        } catch (FileNotFoundException invalid) {
            return null;
        }
    }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        File file = resolve(uri);
        try {
            if ("r".equals(mode)) {
                if (!file.isFile()) throw new FileNotFoundException("Camera image does not exist.");
                return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY);
            }
            if ("w".equals(mode) || "wt".equals(mode) || "rw".equals(mode) || "rwt".equals(mode)) {
                int flags = ParcelFileDescriptor.MODE_READ_WRITE |
                        ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_TRUNCATE;
                return ParcelFileDescriptor.open(file, flags);
            }
            throw new FileNotFoundException("Unsupported camera file mode.");
        } catch (FileNotFoundException error) {
            throw error;
        }
    }

    @Override public int delete(Uri uri, String selection, String[] selectionArgs) {
        try {
            File file = resolve(uri);
            return file.delete() ? 1 : 0;
        } catch (FileNotFoundException invalid) {
            return 0;
        }
    }

    @Override public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException("Insert is not supported.");
    }

    @Override public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        throw new UnsupportedOperationException("Update is not supported.");
    }
}
