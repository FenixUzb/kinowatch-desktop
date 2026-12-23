package gui

import (
	"fmt"
	"strings"
)

var deniedFFmpegOptions = map[string]bool{
	"-i":                  true,
	"-attach":             true,
	"-passlogfile":        true,
	"-protocol_whitelist": true,
	"-safe":               true,
}

var ffmpegProtocolPrefixes = []string{
	"file:", "pipe:", "fd:", "concat:", "data:", "subfile:", "cache:", "async:",
	"crypto:", "http:", "https:", "tcp:", "udp:", "unix:", "ftp:", "sftp:",
	"rtp:", "rtmp:", "srt:", "tls:",
}

func pathLikeFFmpegArg(arg string) bool {
	if arg == "" {
		return false
	}
	lower := strings.ToLower(arg)
	switch {
	case strings.HasPrefix(arg, "/"), strings.HasPrefix(arg, `\`):
		return true
	case strings.HasPrefix(arg, "./"), strings.HasPrefix(arg, "../"), strings.HasPrefix(arg, "~"):
		return true
	case strings.Contains(arg, "://"):
		return true
	case strings.Contains(arg, "=/"), strings.Contains(arg, `=\`):
		return true
	case strings.Contains(lower, "movie="):
		return true
	}
	for _, p := range ffmpegProtocolPrefixes {
		if strings.HasPrefix(lower, p) {
			return true
		}
	}
	return false
}

func numericFFmpegArg(arg string) bool {
	s := strings.TrimPrefix(arg, "-")
	if s == "" {
		return false
	}
	for _, r := range s {
		if (r < '0' || r > '9') && r != '.' {
			return false
		}
	}
	return true
}

func validateFFmpegArgs(args []string) error {
	prevWasOption := false
	for _, a := range args {
		isOption := strings.HasPrefix(a, "-") && a != "-" && !numericFFmpegArg(a)
		switch {
		case isOption && deniedFFmpegOptions[strings.ToLower(a)]:
			return fmt.Errorf("ffmpeg argument %q is not allowed: it would change what ffmpeg reads", a)
		case pathLikeFFmpegArg(a):
			return fmt.Errorf("ffmpeg argument %q names a file or a URL; extra arguments may only carry settings", a)
		case !isOption && !prevWasOption:
			return fmt.Errorf("ffmpeg argument %q would add an input or output file; extra arguments may only carry settings", a)
		}
		prevWasOption = isOption
	}
	return nil
}
