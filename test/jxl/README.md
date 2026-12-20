JPEG XL files for `test/jxl.ts`, as published upstream.

From [libjxl/conformance](https://github.com/libjxl/conformance) (`testcases/<name>/input.jxl`):

- `sunset_logo.jxl` and `alpha_triangles.jxl`: by Jon Sneyers, dedicated to the public domain (CC0).
- `grayscale.jxl`: Copyright (c) the JPEG XL Project Authors, BSD 3-Clause
  ([license](https://github.com/libjxl/conformance/blob/master/LICENSE)).

The pixel values `test/jxl.ts` expects for these three come from each test case's `ref.png`.

From the JPEG XL project's [libjxl/testdata](https://github.com/libjxl/testdata) (`jxl/`), under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/):
`cropped_traffic_light.jxl` (from `jxl/blending/`), `spline_on_first_frame.jxl`, `pq_gradient.jxl`
and `splines.jxl`, which exceeds a decoder limit and so stands for a file that fails to decode.
