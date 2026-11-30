import { mountExterior } from "./exterior/index.js?v=26";
import { mountInterior } from "./interior/index.js?v=25";
import { mountCirculation } from "./circulation/index.js?v=27";
import { mountCost } from "./cost/index.js?v=26";

mountExterior();
mountInterior();
mountCirculation(); // (last: it reads the finished tunnels, and nothing reads it)
mountCost(); // (reads the finished tunnels and the site's temperatures, changes nothing)
