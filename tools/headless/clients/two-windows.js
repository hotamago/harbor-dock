// Headless test client: a GTK 4 app with a desktop file (written by
// tools/headless-test.sh) that opens two windows, like a browser with two
// windows. Used to check that the dock restores every window of an app.
import Gtk from 'gi://Gtk?version=4.0';

const app = new Gtk.Application({application_id: 'io.github.hotamago.HarborDockTestApp'});
app.connect('activate', () => {
    if (app.get_windows().length > 0)
        return;
    for (let i = 1; i <= 2; i++) {
        new Gtk.ApplicationWindow({
            application: app,
            title: `Harbor Dock test window ${i}`,
            default_width: 420,
            default_height: 280,
        }).present();
    }
});
app.run([]);
