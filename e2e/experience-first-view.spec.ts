import { defineFirstViewRequests } from "./helpers/first-view-requests";
import { defineFirstViewSuite } from "./helpers/first-view-suite";

// YL-041a slices a and b, flag-on build (project `w8-regression`, matched by the `experience*` name). Twin: first-view.spec.ts.
defineFirstViewSuite("3D on");
defineFirstViewRequests("3D on");
