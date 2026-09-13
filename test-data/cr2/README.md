# Canon 5D Mark III test images

Upload **original `.CR2` files**, not JPEG previews. This private repository intentionally allows CR2 samples in this folder. Git cannot preserve empty directories, so each set has a README.

## Folders
- `single/`: start with one normal full-RAW photo for import/color/histogram/export validation. Add sRAW/mRAW only if you use those modes; label them.
- `hdr/`: one same-scene sequence with different exposures. Use a subfolder per sequence.
- `focus/`: one scene, different focus distances. Use a subfolder per sequence.
- `noise/`: repeated same-scene frames at matching exposure/focus.
- `astro/`: a star-field light-frame sequence; optional calibration frames in separate subfolders.

## Upload in your browser
1. Navigate to the relevant folder on GitHub.
2. Choose **Add file → Upload files**.
3. Drop the actual CR2 files and commit.

GitHub browser uploads are limited to **25 MiB per file**. Canon CR2 files may exceed this. For files under **100 MiB** use GitHub Desktop, or on your Mac:

```bash
gh repo clone hsy3418/raw-studio
cd raw-studio
# Copy the original CR2 files into test-data/cr2/single/ using Finder.
git add test-data/cr2/
git commit -m "Add Canon 5D Mark III RAW test samples"
git push
```

If you already cloned the repo, run `git pull --ff-only` before adding files instead of cloning again. Files at or above GitHub's 100 MiB limit need Git LFS or a separate agreed storage path; LFS is NOT configured in this initial repository. No need to rename or zip ordinary under-100-MiB CR2s for Git pushes.

## Add context

In each sequence folder, add a short `notes.md` with:
- camera mode (full RAW / mRAW / sRAW), lens, tripod/handheld;
- intended mode: HDR, focus, noise, or astro;
- what the final image should look like and any known motion;
- optional preferred reference frame and bracket order.

Only share images you have permission to use. RAW files can contain GPS, serial numbers and personal image content. Private does not mean encrypted. Keep original backups elsewhere; deleting a committed photo does not remove it from Git history.

Uploading files does not automatically run the editor or guarantee camera compatibility. Tell the assistant after upload so the actual pipeline can be tested against them. Integration tests may discover full-RAW samples in `single/`; keep CI run time and repository size in mind.
