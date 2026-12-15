// The page's way to ask the host where a picture is. The host owns the file system: it resolves the real path and
// refuses one outside the workspace, so the page never builds a file address itself.
import { Facet } from "@codemirror/state";
import type { PictureLookup } from "./widgets.tsx";

/** One lookup, or none (a page whose host cannot show local files draws no picture). */
export const pictureLookup = Facet.define<PictureLookup, PictureLookup | undefined>({
  combine: (values) => values[0],
});
