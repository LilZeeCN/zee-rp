# Human-authored RP9 reference and a native data-only edit

The external [WebStack Axure project](https://github.com/RicardoWesleyli/webstack/blob/main/webstack.rp) by 李智威 is licensed [MIT](https://github.com/RicardoWesleyli/webstack/blob/main/LICENSE.txt). It is a real human-authored reference, not a zee-rp example. The inspected reference SHA-256 is `c2f3d9a4bf448c91aac0e77d21a9f545a962a5632177a5be5c1f215c8373bf16`. The read-only scan reported RP9, one page, seven native Repeaters with real OnItemLoad events, four dynamic panels, and no broken references or structural errors. The third-party binary, images, site URLs and data are not distributed here. No external link in the reference was opened.

[The generated fixture](source.rp1.json) is an independently authored offline index that uses the same class of Axure-native object. It has one actual Repeater, one reusable row template, a native filter, and a details panel that takes the selected row. Generate it from zero, then edit **one native dataset cell** in a copy without recompiling the RP/1 source. Compare before and after native widget, geometry and interaction signatures, and independently replay the exact original and edited files in the official Axure player.

```sh
node benchmarks/native-handoff/human-repeater/replay.mjs /path/to/empty-directory
```

Both files passed 15 official-player assertions. The title updates in both the filtered list and the selected record's detail heading. This establishes data-editability and one reusable Axure-native row template for the tested generated file. This edit was written directly to the native data structure, **not** performed in the desktop editor, and it is not a visual or full-project recreation of WebStack.
