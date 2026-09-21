# Focus stacking

Combine sharp regions from 2–12 photographs focused at different distances into a new editable image. This is not HDR: keep exposure fixed and vary focus only. Originals and their edits are unchanged.

## Use

1. Photograph a static scene from a tripod, with the same camera, resolution, orientation, exposure and white balance. Move focus through the scene; avoid moving the camera.
2. Import the sequence. The visible Library retains all imports; remove mistaken imports with **Delete selected**.
3. In **Library → Catalog**, select 2–12 originals, open **Merge → Focus stack**, and check or change the preselected reference frame. Derived HDR/focus results cannot be inputs.
4. Leave alignment enabled for small shifts and modest focus breathing. If alignment fails, disable it only when the source images are already registered. Different dimensions must be corrected at capture/import; the stacker does not silently resize them.
5. Start stacking. Progress and cooperative cancellation remain available after page reload. A native decode or alignment step may need to finish before cancellation takes effect. Restarting the local server loses job status; completed images remain in the library.
6. The completed FOCUS image is selected automatically. Use existing adjustments, Before/After and JPEG/PNG export. **Download focus master** saves an unedited float32 linear-sRGB TIFF; it is not display-ready, and current edits are not baked into it.

Only one HDR, focus or noise job runs at once. Conflicting controls are disabled. Keep a single server worker.

## What it does

- Stable linear decoding, using common reference RAW white balance when available and disabling frame-dependent LibRaw maximum adjustment. Ordinary original-image rendering is unchanged.
- Local multiscale Laplacian detail scores, spatially smoothed winner masks and linear RGB blending. Uniform/tied regions prefer the reference. No exposure normalization and no HDR tone mapping.
- Alignment uses SIFT matches/RANSAC, then a constrained uniform-scale and translation fit. Scale is limited to 0.95–1.05; center displacement is limited to both 5% per dimension and 128 pixels. Common crop must retain at least 80% of the original area. Rotation/perspective are not supported.
- Sequential decoding, disk-backed intermediates and tiled blending/warping; failures/cancellation clean partial results and publication is atomic. Limits include 50 million pixels, a 16,384-pixel edge bound, a temporary-storage budget and available disk checks. Large stacks may be rejected before reaching the frame-count limit.

## Quality limits

Noise can look like fine detail. Moving subjects, large defocus blur and foreground/background occlusions can cause seams or halos. There are no correction masks or depth-map export. Alignment can reject low-texture or strongly defocused scenes; a rejection is not proof that the photos show different scenes.

Synthetic numerical tests verify detail recovery against both a simple average and single source images, flat-color behavior, tile boundaries and known alignment transforms. Production Chromium tests exercise actual local processing, edits, reload, TIFF/JPEG download, cancellation and alignment failure. Native decoding checks include synthetic DNGs; the existing single-file real Canon CR2 workflow also passes.

**Matched real-camera focus-stack quality, MacBook performance and Safari remain unverified.** Upload a small matching original CR2 sequence to `test-data/cr2/focus/` for camera-specific validation. Do not mistake synthetic test success for validated macro/occlusion quality. See [verification](VERIFICATION.md).
