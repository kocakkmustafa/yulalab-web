import { defineFirstViewRequests } from "./helpers/first-view-requests";
import { defineFirstViewSuite } from "./helpers/first-view-suite";

// YL-041a slices a and b, flag-off build (project `production`). Twin: experience-first-view.spec.ts.
defineFirstViewSuite("3D off");
defineFirstViewRequests("3D off");
