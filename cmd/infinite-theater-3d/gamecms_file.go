// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// gamecms_file.go — hidden `gamecms-file`: download GameCMS progression files (an emblem, a
// backdrop, a nameplate definition) by inventory path into a folder, as the service gives them.
// A research command: it shows what a customization path points to before code reads it.

package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

func runGameCMSFile(args []string) error {
	fs := flag.NewFlagSet("gamecms-file", flag.ContinueOnError)
	out := fs.String("out", "", "folder to write the files into")
	data := fs.String("data", "", dataDirHelp)
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *out == "" || fs.NArg() == 0 {
		return fmt.Errorf("usage: gamecms-file --out <dir> <inventory path>...")
	}
	dir, err := dataDirFor(*data)
	if err != nil {
		return err
	}
	ctx := context.Background()
	api, _, err := apiFor(ctx, authClient(dir))
	if err != nil {
		return fmt.Errorf("sign-in: %w", err)
	}
	if err := os.MkdirAll(*out, 0o755); err != nil {
		return err
	}
	for _, p := range fs.Args() {
		// An inventory path (Inventory/..., Configuration/...) is a progression file; any other
		// path (Waypoint/file/...) is read under the GameCMS endpoint as given.
		get := api.GameCMSFile
		if strings.HasPrefix(p, "Inventory/") || strings.HasPrefix(p, "Configuration/") {
			get = api.ProgressionFile
		}
		b, err := get(ctx, p)
		if err != nil {
			fmt.Printf("%s: %v\n", p, err)
			continue
		}
		f := filepath.Join(*out, strings.ReplaceAll(strings.Trim(p, "/"), "/", "_"))
		if err := os.WriteFile(f, b, 0o644); err != nil {
			return err
		}
		fmt.Printf("%s: %d bytes -> %s\n", p, len(b), f)
	}
	return nil
}
