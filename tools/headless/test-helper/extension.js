// Headless test sessions only (see tools/headless-test.sh).
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class HarborTestHelper extends Extension {
    enable() {
        global.context.unsafe_mode = true;
    }

    disable() {
        global.context.unsafe_mode = false;
    }
}
