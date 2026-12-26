package tr.semahan.gcs;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(UsbSerialMavlinkPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
