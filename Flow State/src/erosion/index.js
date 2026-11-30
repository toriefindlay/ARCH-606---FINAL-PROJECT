import { mountExterior } from "./exterior/index.js?v=24";
import { mountInterior } from "./interior/index.js?v=23";
import { mountCirculation } from "./circulation/index.js?v=25";
import { mountCost } from "./cost/index.js?v=24";

mountExterior();
mountInterior();
mountCirculation(); // (last: it reads the finished tunnels, and nothing reads it)
mountCost(); // (reads the finished tunnels and the site's temperatures, changes nothing)
