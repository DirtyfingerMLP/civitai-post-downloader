# Civitai Post Downloader

This browser extension adds a download-button to the civitai post-pages.

You can select posts and download the selected posts in one go, or you can download a single post while viewing it with one click.

You can specify separate folders for image and video downloads and use tags to name the folders and the files.

Per default the saved items get a filename-prefix to preserve the order in which the media items appear in the post. That's useful because the actual filenames do not always equal the display order in the post itself.

<img width="976" height="649" alt="civitai posts dl 1" src="https://github.com/user-attachments/assets/499f5748-f089-4ed7-a2c8-76c035ddb437" />

## Download & Installation

https://addons.mozilla.org/en-GB/firefox/addon/civitai-multi-post-downloader/

Note: the listing above can lag a little while Mozilla finishes processing an upload.
Until then you can install the very same signed build straight from this repository - click the link,
then open the downloaded file with Firefox (it is signed by Mozilla, so no developer settings are needed):

[dist/20500373bf344266a1c3-1.8.1.xpi](https://github.com/DirtyfingerMLP/civitai-post-downloader/raw/main/dist/20500373bf344266a1c3-1.8.1.xpi)

## Requirements

Firefox or any other browser that accepts .xpi files. 
I haven't tried porting it for chrome yet.

## Android (Firefox for Android)

Downloads work on Firefox for Android too, with two platform limits:

* **No subfolders.** GeckoView has no download-folder API, so files are saved flat into your
  system download directory. The settings page hides the folder fields there and offers a single
  filename pattern instead; desktop keeps its image/video folder paths unchanged.
* **Names and order still work.** The default Android pattern is
  `%username %post-id %prefix %post-title %filename`, which groups files by author and post and
  keeps them in the order they appear in the post (`pos_001`, `pos_002`, ...).

Because the downloads API cannot report progress on Android, the extension fetches each file in
the page and hands it to the browser directly. That means no pause/resume and no download-count
progress bar there - just the files, correctly named.

## License

Released under the [MIT License](LICENSE).
