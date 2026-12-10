module github.com/llampwall/infinite-theater-3d

go 1.26.11

require (
	github.com/JGtm/halo-infinite-files-reader v1.5.0
	github.com/JGtm/halo-infinite-film-decoder v1.11.1
	github.com/webview/webview_go v0.0.0-20240831120633-6173450d4dd6
	github.com/woozymasta/bcn v0.7.0
	golang.org/x/sys v0.50.0
)

require github.com/klauspost/compress v1.20.3 // indirect

replace github.com/webview/webview_go => ./third_party/webview_go
