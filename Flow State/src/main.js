// Bootstrap only: importing a module wires it up. Order matters in one way: parts saved with a
// site are restored in the order they are registered here (see core/persist.js).
import "./view/scene.js?v=19";
import "./ui/hud.js?v=19";
import "./ui/quickbar.js?v=6";
import "./ui/viewcube.js?v=4";
import "./ui/collapse.js?v=16";
import "./site/context.js?v=21";
import "./site/sun.js?v=19";
import "./site/wind.js?v=21";
import "./mass/model3dm.js?v=21";
import "./erosion/index.js?v=25";
import "./facades/index.js?v=26";
import "./structure/index.js?v=25";
import "./floorplans/index.js?v=25";
import "./export/index.js?v=27";
import "./render/index.js?v=27";
import "./library.js?v=25";
import "./ui/start.js?v=21";
import "./ui/help.js?v=17";
