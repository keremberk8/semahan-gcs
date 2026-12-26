package tr.semahan.gcs;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.util.Base64;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Arrays;
import java.util.Map;

/**
 * Pure-Android USB-OTG serial bridge for MAVLink telemetry radios and flight controllers.
 * Supports CDC-ACM (Pixhawk/Cube/ArduPilot/STM32), CP210x (SiK), FTDI, CH340/CH341, and PL2303
 * without any external dependencies.
 */
@CapacitorPlugin(name = "UsbSerialMavlink")
public class UsbSerialMavlinkPlugin extends Plugin {

    private static final String TAG = "UsbSerialMavlink";
    private static final int DEFAULT_BAUD_RATE = 57600;
    private static final int CTRL_TIMEOUT_MS = 1000;
    private static final int READ_TIMEOUT_MS = 200;
    private static final int WRITE_TIMEOUT_MS = 1000;
    private static final int READ_BUFFER_SIZE = 4096;

    // USB Vendor IDs
    private static final int VID_PIXHAWK_3DR = 0x26AC;
    private static final int VID_ARDUPILOT_PIDCODES = 0x1209;
    private static final int VID_CUBEPILOT = 0x2DAE;
    private static final int VID_STMICRO = 0x0483;
    private static final int VID_SILABS_CP210X = 0x10C4;
    private static final int VID_FTDI = 0x0403;
    private static final int VID_QINHENG_CH340 = 0x1A86;
    private static final int VID_PROLIFIC_PL2303 = 0x067B;

    // USB control transfer request types
    private static final int REQTYPE_HOST_TO_DEV_CLASS_IFACE = 0x21;
    private static final int REQTYPE_HOST_TO_DEV_VENDOR_IFACE = 0x41;
    private static final int REQTYPE_HOST_TO_DEV_VENDOR_DEV = 0x40;

    // CDC-ACM / PL2303 requests
    private static final int CDC_SET_LINE_CODING = 0x20;
    private static final int CDC_SET_CONTROL_LINE_STATE = 0x22;

    // CP210x requests
    private static final int CP210X_IFC_ENABLE = 0x00;
    private static final int CP210X_SET_LINE_CTL = 0x03;
    private static final int CP210X_SET_MHS = 0x07;
    private static final int CP210X_SET_BAUDRATE = 0x1E;

    // FTDI requests and sub-integer divisor encoding table (Linux ftdi_sio)
    private static final int FTDI_RESET = 0x00;
    private static final int FTDI_SET_MODEM_CTRL = 0x01;
    private static final int FTDI_SET_BAUD_RATE = 0x03;
    private static final int FTDI_SET_DATA = 0x04;
    private static final int[] FTDI_FRAC_CODES = { 0, 3, 2, 4, 1, 5, 6, 7 };

    // CH340/CH341 requests
    private static final int CH340_SERIAL_INIT = 0xA1;
    private static final int CH340_WRITE_REG = 0x9A;
    private static final int CH340_MODEM_CTRL = 0xA4;

    private final Object ioLock = new Object();
    private final Object writeLock = new Object();

    private UsbDeviceConnection connection;
    private UsbInterface claimedDataInterface;
    private UsbInterface claimedCommInterface;
    private UsbEndpoint endpointIn;
    private UsbEndpoint endpointOut;
    private volatile boolean reading = false;
    private Thread readerThread;

    private BroadcastReceiver permissionReceiver;
    private Context registeredReceiverContext;
    private PluginCall pendingConnectCall;

    @PluginMethod
    public void listDevices(PluginCall call) {
        UsbManager usbManager = getUsbManager();
        if (usbManager == null) {
            call.reject("USB servisi kullanılamıyor.");
            return;
        }

        JSArray devices = new JSArray();
        Map<String, UsbDevice> deviceMap = usbManager.getDeviceList();
        if (deviceMap != null) {
            for (UsbDevice device : deviceMap.values()) {
                JSObject item = new JSObject();
                item.put("deviceId", device.getDeviceId());
                item.put("vendorId", device.getVendorId());
                item.put("productId", device.getProductId());
                item.put("deviceName", device.getDeviceName());
                item.put("productName", safeProductName(device));
                item.put("driver", detectDriver(device));
                devices.put(item);
            }
        }

        JSObject result = new JSObject();
        result.put("devices", devices);
        call.resolve(result);
    }

    @PluginMethod
    public void connect(PluginCall call) {
        UsbManager usbManager = getUsbManager();
        if (usbManager == null) {
            call.reject("USB servisi kullanılamıyor.");
            return;
        }

        Map<String, UsbDevice> deviceMap = usbManager.getDeviceList();
        if (deviceMap == null || deviceMap.isEmpty()) {
            call.reject("Bağlı USB cihazı bulunamadı.");
            return;
        }

        Integer requestedDeviceId = call.getInt("deviceId");
        Integer requestedBaud = call.getInt("baudRate", DEFAULT_BAUD_RATE);
        final int baudRate = (requestedBaud != null && requestedBaud > 0) ? requestedBaud : DEFAULT_BAUD_RATE;

        UsbDevice target = null;
        if (requestedDeviceId != null) {
            for (UsbDevice d : deviceMap.values()) {
                if (d.getDeviceId() == requestedDeviceId) {
                    target = d;
                    break;
                }
            }
            if (target == null) {
                call.reject("Seçilen USB cihazı bulunamadı (deviceId=" + requestedDeviceId + ").");
                return;
            }
        } else {
            target = deviceMap.values().iterator().next();
        }

        if (usbManager.hasPermission(target)) {
            openAndStart(usbManager, target, baudRate, call);
            return;
        }

        requestUsbPermissionAndConnect(usbManager, target, baudRate, call);
    }

    @PluginMethod
    public void write(PluginCall call) {
        String base64 = call.getString("base64");
        if (base64 == null) {
            base64 = call.getString("data");
        }
        if (base64 == null) {
            call.reject("Gönderilecek base64 veri eksik.");
            return;
        }

        final byte[] payload;
        try {
            payload = Base64.decode(base64, Base64.DEFAULT);
        } catch (IllegalArgumentException ex) {
            call.reject("Geçersiz base64 veri: " + ex.getMessage());
            return;
        }

        if (payload.length == 0) {
            JSObject ok = new JSObject();
            ok.put("ok", true);
            ok.put("bytesWritten", 0);
            call.resolve(ok);
            return;
        }

        final UsbDeviceConnection conn;
        final UsbEndpoint out;
        synchronized (ioLock) {
            conn = this.connection;
            out = this.endpointOut;
        }

        if (conn == null || out == null) {
            call.reject("USB cihazı bağlı değil.");
            return;
        }

        synchronized (writeLock) {
            int offset = 0;
            while (offset < payload.length) {
                int chunkLen = Math.min(payload.length - offset, READ_BUFFER_SIZE);
                int written = conn.bulkTransfer(out, payload, offset, chunkLen, WRITE_TIMEOUT_MS);
                if (written <= 0) {
                    call.reject("USB veri gönderimi başarısız oldu (kod=" + written + ").");
                    return;
                }
                offset += written;
            }

            JSObject ok = new JSObject();
            ok.put("ok", true);
            ok.put("bytesWritten", offset);
            call.resolve(ok);
        }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        cleanupAll(true);
        JSObject result = new JSObject();
        result.put("ok", true);
        call.resolve(result);
    }

    @Override
    protected void handleOnDestroy() {
        cleanupAll(false);
        super.handleOnDestroy();
    }

    private void requestUsbPermissionAndConnect(
        final UsbManager usbManager,
        final UsbDevice target,
        final int baudRate,
        final PluginCall call
    ) {
        Context context = getContext();
        if (context == null) {
            call.reject("Android bağlamı (Context) kullanılamıyor.");
            return;
        }
        final Context appContext = context.getApplicationContext();
        final String action = appContext.getPackageName() + ".USB_PERMISSION";
        final int targetDeviceId = target.getDeviceId();

        // Replace any stale permission request receiver before registering a new one.
        PluginCall staleCall = clearPermissionReceiverLockedSafe();
        if (staleCall != null) {
            staleCall.reject("Yeni bir USB bağlantı isteği başlatıldı.");
        }

        final BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context ctx, Intent intent) {
                if (intent == null || !action.equals(intent.getAction())) {
                    return;
                }

                UsbDevice permDevice = getUsbDeviceExtra(intent);
                if (permDevice != null && permDevice.getDeviceId() != targetDeviceId) {
                    return;
                }

                synchronized (ioLock) {
                    if (permissionReceiver != this) {
                        return;
                    }
                    unregisterReceiverLocked();
                    pendingConnectCall = null;
                }

                boolean granted = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false);
                if (!granted) {
                    call.reject("USB cihaz erişim izni reddedildi.");
                    return;
                }

                UsbDevice deviceToOpen = permDevice != null ? permDevice : target;
                openAndStart(usbManager, deviceToOpen, baudRate, call);
            }
        };

        synchronized (ioLock) {
            permissionReceiver = receiver;
            registeredReceiverContext = appContext;
            pendingConnectCall = call;
        }

        IntentFilter filter = new IntentFilter(action);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                appContext.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED);
            } else {
                appContext.registerReceiver(receiver, filter);
            }

            // Explicit package-scoped Intent is required for FLAG_MUTABLE on Android 14+ (API 34-36).
            Intent permissionIntent = new Intent(action);
            permissionIntent.setPackage(appContext.getPackageName());

            int pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                pendingFlags |= PendingIntent.FLAG_MUTABLE;
            }
            PendingIntent pendingIntent = PendingIntent.getBroadcast(appContext, 0, permissionIntent, pendingFlags);
            usbManager.requestPermission(target, pendingIntent);
        } catch (RuntimeException ex) {
            synchronized (ioLock) {
                if (permissionReceiver == receiver) {
                    unregisterReceiverLocked();
                    pendingConnectCall = null;
                }
            }
            call.reject("USB izni istenemedi: " + ex.getMessage());
        }
    }

    private void openAndStart(UsbManager usbManager, UsbDevice device, int baudRate, PluginCall call) {
        stopConnectionAndReader();

        UsbDeviceConnection conn = usbManager.openDevice(device);
        if (conn == null) {
            call.reject("USB bağlantısı açılamadı.");
            return;
        }

        UsbInterface commIface = null;
        UsbInterface selectedDataIface = null;
        UsbEndpoint selectedIn = null;
        UsbEndpoint selectedOut = null;
        int bestScore = -1;

        for (int i = 0; i < device.getInterfaceCount(); i++) {
            UsbInterface iface = device.getInterface(i);
            if (commIface == null && iface.getInterfaceClass() == UsbConstants.USB_CLASS_COMM) {
                commIface = iface;
            }

            UsbEndpoint foundIn = null;
            UsbEndpoint foundOut = null;
            for (int j = 0; j < iface.getEndpointCount(); j++) {
                UsbEndpoint ep = iface.getEndpoint(j);
                if (ep.getType() != UsbConstants.USB_ENDPOINT_XFER_BULK) {
                    continue;
                }
                if (ep.getDirection() == UsbConstants.USB_DIR_IN && foundIn == null) {
                    foundIn = ep;
                } else if (ep.getDirection() == UsbConstants.USB_DIR_OUT && foundOut == null) {
                    foundOut = ep;
                }
            }

            if (foundIn != null && foundOut != null) {
                int ifaceClass = iface.getInterfaceClass();
                int score = 1;
                if (ifaceClass == UsbConstants.USB_CLASS_CDC_DATA) {
                    score = 3;
                } else if (ifaceClass == UsbConstants.USB_CLASS_VENDOR_SPEC) {
                    score = 2;
                }
                if (score > bestScore) {
                    bestScore = score;
                    selectedDataIface = iface;
                    selectedIn = foundIn;
                    selectedOut = foundOut;
                }
            }
        }

        if (selectedDataIface == null || selectedIn == null || selectedOut == null) {
            conn.close();
            call.reject("Uygun USB bulk uç noktaları (IN/OUT) bulunamadı.");
            return;
        }

        if (!conn.claimInterface(selectedDataIface, true)) {
            conn.close();
            call.reject("USB veri arayüzü ayrılamadı.");
            return;
        }

        UsbInterface claimedComm = null;
        if (commIface != null && commIface.getId() != selectedDataIface.getId()) {
            if (conn.claimInterface(commIface, true)) {
                claimedComm = commIface;
            }
        }

        final String driver = detectDriver(device);
        final int ctrlIfaceIndex = (commIface != null) ? commIface.getId() : selectedDataIface.getId();
        configureSerial(conn, driver, ctrlIfaceIndex, baudRate);

        final Thread thread;
        synchronized (ioLock) {
            this.connection = conn;
            this.claimedDataInterface = selectedDataIface;
            this.claimedCommInterface = claimedComm;
            this.endpointIn = selectedIn;
            this.endpointOut = selectedOut;
            this.reading = true;

            final UsbDeviceConnection readerConn = conn;
            final UsbEndpoint readerEpIn = selectedIn;
            final boolean isFtdi = "FTDI".equals(driver);

            thread = new Thread(
                () -> runReadLoop(readerConn, readerEpIn, isFtdi),
                "semahan-usb-reader"
            );
            thread.setDaemon(true);
            this.readerThread = thread;
        }
        thread.start();

        JSObject result = new JSObject();
        result.put("ok", true);
        result.put("deviceName", device.getDeviceName());
        result.put("baudRate", baudRate);
        result.put("driver", driver);
        call.resolve(result);
    }

    private void runReadLoop(UsbDeviceConnection conn, UsbEndpoint epIn, boolean stripFtdiHeader) {
        final int pktSize = Math.max(epIn.getMaxPacketSize(), 64);
        final byte[] buffer = new byte[Math.max(pktSize, READ_BUFFER_SIZE)];

        while (reading && !Thread.currentThread().isInterrupted()) {
            int len;
            try {
                len = conn.bulkTransfer(epIn, buffer, buffer.length, READ_TIMEOUT_MS);
            } catch (Exception ex) {
                if (reading) {
                    Log.w(TAG, "USB read loop exception: " + ex.getMessage());
                }
                break;
            }

            if (len <= 0) {
                continue;
            }

            final String base64;
            if (stripFtdiHeader) {
                byte[] stripped = stripFtdiStatusBytes(buffer, len, pktSize);
                if (stripped.length == 0) {
                    continue;
                }
                base64 = Base64.encodeToString(stripped, Base64.NO_WRAP);
            } else {
                base64 = Base64.encodeToString(buffer, 0, len, Base64.NO_WRAP);
            }

            JSObject event = new JSObject();
            event.put("data", base64);
            notifyListeners("usbData", event);
        }
    }

    /**
     * FTDI chips prepend 2 modem/line status bytes to every USB bulk-IN packet.
     */
    private static byte[] stripFtdiStatusBytes(byte[] src, int totalLen, int packetSize) {
        if (totalLen <= 2) {
            return new byte[0];
        }
        int step = Math.max(packetSize, 3);
        byte[] out = new byte[totalLen];
        int outLen = 0;
        for (int offset = 0; offset < totalLen; offset += step) {
            int chunkEnd = Math.min(offset + step, totalLen);
            int payloadStart = offset + 2;
            if (payloadStart < chunkEnd) {
                int payloadLen = chunkEnd - payloadStart;
                System.arraycopy(src, payloadStart, out, outLen, payloadLen);
                outLen += payloadLen;
            }
        }
        return (outLen == out.length) ? out : Arrays.copyOf(out, outLen);
    }

    private void configureSerial(UsbDeviceConnection conn, String driver, int ifaceIndex, int baudRate) {
        switch (driver) {
            case "CP210x":
                configureCp210x(conn, ifaceIndex, baudRate);
                break;
            case "FTDI":
                configureFtdi(conn, baudRate);
                break;
            case "CH340":
                configureCh340(conn, baudRate);
                break;
            case "PL2303":
            case "CDC-ACM":
            default:
                configureCdcAcm(conn, ifaceIndex, baudRate);
                break;
        }
    }

    private void configureCdcAcm(UsbDeviceConnection conn, int ifaceIndex, int baudRate) {
        byte[] lineCoding = {
            (byte) (baudRate & 0xFF),
            (byte) ((baudRate >> 8) & 0xFF),
            (byte) ((baudRate >> 16) & 0xFF),
            (byte) ((baudRate >> 24) & 0xFF),
            0x00, // 1 stop bit
            0x00, // no parity
            0x08  // 8 data bits
        };
        int r1 = conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_CLASS_IFACE,
            CDC_SET_LINE_CODING,
            0,
            ifaceIndex,
            lineCoding,
            lineCoding.length,
            CTRL_TIMEOUT_MS
        );
        int r2 = conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_CLASS_IFACE,
            CDC_SET_CONTROL_LINE_STATE,
            0x03, // DTR | RTS
            ifaceIndex,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        if (r1 < 0 || r2 < 0) {
            Log.w(TAG, "CDC-ACM control transfer warning (coding=" + r1 + ", ctrl=" + r2 + ")");
        }
    }

    private void configureCp210x(UsbDeviceConnection conn, int ifaceIndex, int baudRate) {
        int r1 = conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_IFACE,
            CP210X_IFC_ENABLE,
            0x0001,
            ifaceIndex,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_IFACE,
            CP210X_SET_LINE_CTL,
            0x0800, // 8 data bits, no parity, 1 stop bit
            ifaceIndex,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        byte[] baudBytes = {
            (byte) (baudRate & 0xFF),
            (byte) ((baudRate >> 8) & 0xFF),
            (byte) ((baudRate >> 16) & 0xFF),
            (byte) ((baudRate >> 24) & 0xFF)
        };
        int r2 = conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_IFACE,
            CP210X_SET_BAUDRATE,
            0,
            ifaceIndex,
            baudBytes,
            baudBytes.length,
            CTRL_TIMEOUT_MS
        );
        conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_IFACE,
            CP210X_SET_MHS,
            0x0303, // assert DTR & RTS with mask bits
            ifaceIndex,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        if (r1 < 0 || r2 < 0) {
            Log.w(TAG, "CP210x control transfer warning (enable=" + r1 + ", baud=" + r2 + ")");
        }
    }

    private void configureFtdi(UsbDeviceConnection conn, int baudRate) {
        int r1 = conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_DEV,
            FTDI_RESET,
            0x0000, // SIO_RESET_SIO
            0,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_DEV,
            FTDI_SET_DATA,
            0x0008, // 8N1
            0,
            null,
            0,
            CTRL_TIMEOUT_MS
        );

        int encodedDivisor = computeFtdiDivisor(baudRate);
        int value = encodedDivisor & 0xFFFF;
        int index = (encodedDivisor >> 16) & 0xFFFF;

        int r2 = conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_DEV,
            FTDI_SET_BAUD_RATE,
            value,
            index,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_DEV,
            FTDI_SET_MODEM_CTRL,
            0x0303, // DTR | RTS with mask bits
            0,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        if (r1 < 0 || r2 < 0) {
            Log.w(TAG, "FTDI control transfer warning (reset=" + r1 + ", baud=" + r2 + ")");
        }
    }

    private static int computeFtdiDivisor(int baudRate) {
        if (baudRate >= 3_000_000) {
            return 0;
        }
        if (baudRate == 2_000_000) {
            return 1;
        }
        int divisor8 = Math.round((3_000_000f * 8f) / Math.max(baudRate, 1));
        if (divisor8 < 1) {
            divisor8 = 1;
        }
        int bestDivisor = divisor8 / 8;
        int fracIdx = divisor8 % 8;
        if (bestDivisor == 0) {
            bestDivisor = 1;
            fracIdx = 0;
        }
        return bestDivisor | (FTDI_FRAC_CODES[fracIdx] << 14);
    }

    private void configureCh340(UsbDeviceConnection conn, int baudRate) {
        int r1 = conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_DEV,
            CH340_SERIAL_INIT,
            0,
            0,
            null,
            0,
            CTRL_TIMEOUT_MS
        );

        int a;
        int b;
        if (baudRate == 921600) {
            a = 0xF387; // prescaler 7 (12 MHz / 13) + divisor latch bit 0x80
            b = 0x0000;
        } else {
            long factor = 1532620800L / Math.max(baudRate, 1);
            int divisor = 3;
            while (factor > 0xFFF0L && divisor > 0) {
                factor >>= 3;
                divisor--;
            }
            if (factor > 0xFFF0L) {
                factor = 0xFFF0L;
            }
            long val = 0x10000L - factor;
            a = (int) ((val & 0xFF00L) | divisor | 0x80);
            b = (int) (val & 0x00FFL);
        }

        int r2 = conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_DEV,
            CH340_WRITE_REG,
            0x1312,
            a,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        int r3 = conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_DEV,
            CH340_WRITE_REG,
            0x0F2C,
            b,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        // LCR: 8 data bits, no parity, 1 stop bit, RX/TX enabled
        conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_DEV,
            CH340_WRITE_REG,
            0x2518,
            0x00C3,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        // Assert DTR & RTS (active-low on CH340)
        conn.controlTransfer(
            REQTYPE_HOST_TO_DEV_VENDOR_DEV,
            CH340_MODEM_CTRL,
            (~(0x20 | 0x40)) & 0xFF,
            0,
            null,
            0,
            CTRL_TIMEOUT_MS
        );
        if (r1 < 0 || r2 < 0 || r3 < 0) {
            Log.w(TAG, "CH340 control transfer warning (init=" + r1 + ", a=" + r2 + ", b=" + r3 + ")");
        }
    }

    private void cleanupAll(boolean rejectPending) {
        PluginCall pending = clearPermissionReceiverLockedSafe();
        if (rejectPending && pending != null) {
            pending.reject("USB bağlantısı kesildi.");
        }
        stopConnectionAndReader();
    }

    private PluginCall clearPermissionReceiverLockedSafe() {
        synchronized (ioLock) {
            unregisterReceiverLocked();
            PluginCall stale = pendingConnectCall;
            pendingConnectCall = null;
            return stale;
        }
    }

    private void unregisterReceiverLocked() {
        if (permissionReceiver != null && registeredReceiverContext != null) {
            try {
                registeredReceiverContext.unregisterReceiver(permissionReceiver);
            } catch (IllegalArgumentException ignored) {
                // Receiver was already unregistered or never registered.
            }
        }
        permissionReceiver = null;
        registeredReceiverContext = null;
    }

    private void stopConnectionAndReader() {
        final Thread threadToJoin;
        final UsbDeviceConnection connToClose;
        final UsbInterface dataToRelease;
        final UsbInterface commToRelease;

        synchronized (ioLock) {
            reading = false;
            threadToJoin = readerThread;
            readerThread = null;
            connToClose = connection;
            connection = null;
            dataToRelease = claimedDataInterface;
            claimedDataInterface = null;
            commToRelease = claimedCommInterface;
            claimedCommInterface = null;
            endpointIn = null;
            endpointOut = null;
        }

        if (threadToJoin != null) {
            threadToJoin.interrupt();
            if (threadToJoin != Thread.currentThread()) {
                try {
                    threadToJoin.join(350);
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                }
            }
        }

        if (connToClose != null) {
            if (dataToRelease != null) {
                try {
                    connToClose.releaseInterface(dataToRelease);
                } catch (Exception ignored) {
                    // Best effort cleanup.
                }
            }
            if (commToRelease != null) {
                try {
                    connToClose.releaseInterface(commToRelease);
                } catch (Exception ignored) {
                    // Best effort cleanup.
                }
            }
            try {
                connToClose.close();
            } catch (Exception ignored) {
                // Best effort cleanup.
            }
        }
    }

    private UsbManager getUsbManager() {
        Context context = getContext();
        if (context == null) {
            return null;
        }
        return (UsbManager) context.getSystemService(Context.USB_SERVICE);
    }

    @SuppressWarnings("deprecation")
    private static UsbDevice getUsbDeviceExtra(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice.class);
        }
        return intent.getParcelableExtra(UsbManager.EXTRA_DEVICE);
    }

    private static String safeProductName(UsbDevice device) {
        try {
            String name = device.getProductName();
            return name != null ? name : "";
        } catch (SecurityException ex) {
            return "";
        }
    }

    private static String detectDriver(UsbDevice device) {
        int vid = device.getVendorId();
        switch (vid) {
            case VID_SILABS_CP210X:
                return "CP210x";
            case VID_FTDI:
                return "FTDI";
            case VID_QINHENG_CH340:
                return "CH340";
            case VID_PROLIFIC_PL2303:
                return "PL2303";
            case VID_PIXHAWK_3DR:
            case VID_ARDUPILOT_PIDCODES:
            case VID_CUBEPILOT:
            case VID_STMICRO:
                return "CDC-ACM";
            default:
                break;
        }

        for (int i = 0; i < device.getInterfaceCount(); i++) {
            int cls = device.getInterface(i).getInterfaceClass();
            if (cls == UsbConstants.USB_CLASS_COMM || cls == UsbConstants.USB_CLASS_CDC_DATA) {
                return "CDC-ACM";
            }
        }
        return "Generic";
    }
}
