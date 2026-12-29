package app.pegasi.stacker;

import android.os.Build;
import android.os.Bundle;
import android.view.Display;
import android.view.Window;
import android.view.WindowManager;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        enableHighRefreshRate();
    }

    /**
     * Requests the display's highest supported refresh rate (e.g. 120Hz) at the current resolution.
     */
    private void enableHighRefreshRate() {
        Window window = getWindow();
        if (window == null) return;

        Display display = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? getDisplay()
                : getWindowManager().getDefaultDisplay();
        if (display == null) return;

        Display.Mode currentMode = display.getMode();
        Display.Mode bestMode = currentMode;
        for (Display.Mode mode : display.getSupportedModes()) {
            if (mode.getPhysicalWidth() == currentMode.getPhysicalWidth()
                    && mode.getPhysicalHeight() == currentMode.getPhysicalHeight()
                    && mode.getRefreshRate() > bestMode.getRefreshRate()) {
                bestMode = mode;
            }
        }

        WindowManager.LayoutParams params = window.getAttributes();
        if (bestMode.getModeId() != params.preferredDisplayModeId) {
            params.preferredDisplayModeId = bestMode.getModeId();
            params.preferredRefreshRate = bestMode.getRefreshRate();
            window.setAttributes(params);
        }
    }
}
