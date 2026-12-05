import _js from "./userscript.js";
import _css from "!css-loader!./style.css";
import _vinylCss from "!css-loader!./vinyl.css";

export const resources = {
  "userscript.js": _js,
  "style.css": _css,
  "vinyl.css": _vinylCss
};
