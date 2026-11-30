// Bootstrap only: importing a module wires it up. Order matters in one way: parts saved with a
// site are restored in the order they are registered here (see core/persist.js).
import "./view/scene.js?v=20";
import "./ui/hud.js?v=20";
import "./ui/quickbar.js?v=10";
import "./ui/viewcube.js?v=6";
import "./ui/collapse.js?v=16";
import "./site/context.js?v=22";
import "./site/sun.js?v=20";
import "./site/wind.js?v=23";
import "./mass/model3dm.js?v=23";
import "./erosion/index.js?v=29";
import "./facades/index.js?v=30";
import "./structure/index.js?v=29";
import "./floorplans/index.js?v=29";
import "./export/index.js?v=31";
import "./render/index.js?v=31";
import "./library.js?v=29";
import "./ui/start.js?v=22";
import "./ui/help.js?v=17";
import "./ui/datatables.js?v=4";
