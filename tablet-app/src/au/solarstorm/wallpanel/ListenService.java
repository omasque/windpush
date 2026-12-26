package au.solarstorm.wallpanel;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.os.IBinder;

/** Does nothing except exist. Without a foreground service Android calls the app idle a minute after the screen goes off and
    switches off its wake lock, so the page stops hearing about a person at the camera (measured 26 Dec 2026). */
public class ListenService extends Service {
    @Override public int onStartCommand(Intent i, int flags, int id) {
        getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel("listen", "Listening for the camera", NotificationManager.IMPORTANCE_MIN));
        startForeground(1, new Notification.Builder(this, "listen").setSmallIcon(android.R.drawable.ic_menu_view).setContentTitle("Wall Panel").setContentText("Lights the screen when someone is at the camera").build());
        return START_NOT_STICKY;   // the activity starts it again
    }
    @Override public IBinder onBind(Intent i) { return null; }
}
