package local.deepseek.chat;

import android.app.Activity;
import android.graphics.ImageFormat;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureFailure;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.Looper;
import android.util.Size;
import android.view.Surface;

import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.Comparator;
import java.util.function.BiConsumer;

/** One Camera2 still capture at a time. Camera ownership and callbacks stay on the main looper. */
final class PhoneCamera {
    private static final int MAX_JPEG_BYTES = 3 * 1024 * 1024;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Shot current;

    void take(Activity owner, String id, boolean front, BiConsumer<byte[], String> result) {
        if (current != null) {
            result.accept(null, "busy");
            return;
        }
        Shot shot = new Shot(id, result);
        current = shot;
        main.postDelayed(shot.timeout, 8_000);
        try {
            CameraManager manager = owner.getSystemService(CameraManager.class);
            int lens = front ? CameraCharacteristics.LENS_FACING_FRONT : CameraCharacteristics.LENS_FACING_BACK;
            for (String cameraId : manager.getCameraIdList()) {
                CameraCharacteristics config = manager.getCameraCharacteristics(cameraId);
                if (!Integer.valueOf(lens).equals(config.get(CameraCharacteristics.LENS_FACING))) continue;
                StreamConfigurationMap streams = config.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                if (streams == null) continue;
                Size jpeg = chooseSize(streams.getOutputSizes(ImageFormat.JPEG), 1600);
                Size preview = chooseSize(streams.getOutputSizes(ImageFormat.YUV_420_888), 640);
                if (jpeg == null || preview == null) continue;
                int rotation = owner.getWindowManager().getDefaultDisplay().getRotation();
                Integer sensor = config.get(CameraCharacteristics.SENSOR_ORIENTATION);
                shot.open(manager, cameraId, jpeg, preview, jpegOrientation(sensor == null ? 0 : sensor, rotation, front));
                return;
            }
            shot.finish(null, "no-lens");
        } catch (SecurityException denied) {
            shot.finish(null, "permission");
        } catch (CameraAccessException | RuntimeException unavailable) {
            shot.finish(null, "unavailable");
        }
    }

    void cancel(String id) {
        Shot shot = current;
        if (shot != null && (id == null || id.equals(shot.id))) shot.finish(null, "cancelled");
    }

    static Size chooseSize(Size[] sizes, int maxDimension) {
        if (sizes == null || sizes.length == 0) return null;
        Comparator<Size> area = Comparator.comparingLong(size -> (long) size.getWidth() * size.getHeight());
        return Arrays.stream(sizes).filter(size -> Math.max(size.getWidth(), size.getHeight()) <= maxDimension)
            .max(area).orElseGet(() -> Arrays.stream(sizes).min(area).orElse(null));
    }

    static int jpegOrientation(int sensor, int displayRotation, boolean front) {
        // Surface rotation constants are quarter turns; convert display rotation into device orientation.
        int degrees = displayRotation * 90;
        return (sensor + (front ? degrees : -degrees) + 360) % 360;
    }

    private final class Shot {
        final String id;
        final BiConsumer<byte[], String> result;
        final Runnable timeout = () -> finish(null, "timeout");
        CameraDevice device;
        CameraCaptureSession session;
        ImageReader jpegReader;
        ImageReader previewReader;

        Shot(String id, BiConsumer<byte[], String> result) {
            this.id = id;
            this.result = result;
        }

        void open(CameraManager manager, String cameraId, Size jpeg, Size preview, int orientation) throws CameraAccessException {
            jpegReader = ImageReader.newInstance(jpeg.getWidth(), jpeg.getHeight(), ImageFormat.JPEG, 2);
            previewReader = ImageReader.newInstance(preview.getWidth(), preview.getHeight(), ImageFormat.YUV_420_888, 2);
            jpegReader.setOnImageAvailableListener(this::deliverJpeg, main);
            previewReader.setOnImageAvailableListener(reader -> {
                if (current != this) return;
                Image frame = reader.acquireLatestImage();
                if (frame != null) frame.close();
            }, main);
            manager.openCamera(cameraId, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice opened) {
                    if (current != Shot.this) {
                        opened.close();
                        return;
                    }
                    device = opened;
                    configure(orientation);
                }

                @Override public void onDisconnected(CameraDevice disconnected) {
                    if (device != disconnected) disconnected.close();
                    finish(null, "unavailable");
                }

                @Override public void onError(CameraDevice failed, int error) {
                    if (device != failed) failed.close();
                    finish(null, error == ERROR_CAMERA_IN_USE || error == ERROR_MAX_CAMERAS_IN_USE ? "busy" : "unavailable");
                }
            }, main);
        }

        private void configure(int orientation) {
            Surface preview = previewReader.getSurface();
            Surface jpeg = jpegReader.getSurface();
            try {
                device.createCaptureSession(Arrays.asList(preview, jpeg), new CameraCaptureSession.StateCallback() {
                    @Override public void onConfigured(CameraCaptureSession configured) {
                        if (current != Shot.this) {
                            configured.close();
                            return;
                        }
                        session = configured;
                        try {
                            CaptureRequest.Builder meter = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                            meter.addTarget(preview);
                            meter.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
                            session.setRepeatingRequest(meter.build(), new CameraCaptureSession.CaptureCallback() {
                                private boolean firstFrame = true;

                                @Override public void onCaptureCompleted(CameraCaptureSession active,
                                        CaptureRequest request, android.hardware.camera2.TotalCaptureResult result) {
                                    if (firstFrame && current == Shot.this) {
                                        firstFrame = false;
                                        main.postDelayed(() -> captureJpeg(jpeg, orientation), 600);
                                    }
                                }
                            }, main);
                        } catch (CameraAccessException | RuntimeException unavailable) {
                            finish(null, "unavailable");
                        }
                    }

                    @Override public void onConfigureFailed(CameraCaptureSession failed) {
                        failed.close();
                        finish(null, "unavailable");
                    }
                }, main);
            } catch (CameraAccessException | RuntimeException unavailable) {
                finish(null, "unavailable");
            }
        }

        private void captureJpeg(Surface jpeg, int orientation) {
            if (current != this) return;
            try {
                CaptureRequest.Builder still = device.createCaptureRequest(CameraDevice.TEMPLATE_STILL_CAPTURE);
                still.addTarget(jpeg);
                still.set(CaptureRequest.JPEG_ORIENTATION, orientation);
                still.set(CaptureRequest.JPEG_QUALITY, (byte) 88);
                still.set(CaptureRequest.CONTROL_AE_MODE, CaptureRequest.CONTROL_AE_MODE_ON);
                still.set(CaptureRequest.FLASH_MODE, CaptureRequest.FLASH_MODE_OFF);
                session.capture(still.build(), new CameraCaptureSession.CaptureCallback() {
                    @Override public void onCaptureFailed(CameraCaptureSession active,
                            CaptureRequest request, CaptureFailure failure) {
                        finish(null, "unavailable");
                    }
                }, main);
            } catch (CameraAccessException | RuntimeException unavailable) {
                finish(null, "unavailable");
            }
        }

        private void deliverJpeg(ImageReader reader) {
            if (current != this) return;
            byte[] bytes;
            try (Image photo = reader.acquireNextImage()) {
                if (photo == null) return;
                ByteBuffer buffer = photo.getPlanes()[0].getBuffer();
                if (!buffer.hasRemaining() || buffer.remaining() > MAX_JPEG_BYTES) {
                    bytes = null;
                } else {
                    bytes = new byte[buffer.remaining()];
                    buffer.get(bytes);
                }
            } catch (RuntimeException unavailable) {
                bytes = null;
            }
            finish(bytes, bytes == null ? "unavailable" : "");
        }

        void finish(byte[] photo, String error) {
            if (current != this) return;
            current = null;
            main.removeCallbacks(timeout);
            if (session != null) session.close();
            if (device != null) device.close();
            if (previewReader != null) previewReader.close();
            if (jpegReader != null) jpegReader.close();
            result.accept(photo, error);
        }
    }
}
