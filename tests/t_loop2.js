import { watchLoops } from "./lib.js";
export default (t) => watchLoops(t, [["3 frames at 10%", 60, 62, 0.1, 0, 10], ["5 frames at 100%", 60, 64, 1, 0, 10], ["1 frame", 70, 70, 1, 0, 10], ["6 frames, held 1/4 s", 80, 85, 1, 250, 2],
    ["end of video", 60, 89, 1, 0, 4], ["start of video", 0, 29, 1, 0, 4]]);
