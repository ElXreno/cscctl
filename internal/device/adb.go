package device

import (
	"bytes"
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/ElXreno/cscctl/protocol"
)

var (
	cscListPaths     = protocol.Default.CSCListPaths
	dialerPackage    = protocol.Default.DialerPackage
	dialerPoundID    = protocol.Default.DialerPoundID
	testMenuPackage  = protocol.Default.TestMenuPackage
	uiDumpRemotePath = protocol.Default.UIDumpRemotePath
	boundsPattern    = regexp.MustCompile(`\[(\d+),(\d+)\]\[(\d+),(\d+)\]`)
)

type ADBStatus struct {
	BlockATCmd      string
	AutoBlocker     string
	BCServiceFrozen bool
}

func AvailableCSCs(ctx context.Context) ([]string, error) {
	if _, err := exec.LookPath("adb"); err != nil {
		return nil, fmt.Errorf("adb not found in PATH (needed to read the device CSC list)")
	}
	var lastErr error
	for _, path := range cscListPaths {
		out, err := exec.CommandContext(ctx, "adb", "shell", "cat", path).Output()
		if err != nil {
			lastErr = err
			continue
		}
		if codes := parseCSCList(string(out)); len(codes) > 0 {
			return codes, nil
		}
	}
	if lastErr != nil {
		return nil, fmt.Errorf("read CSC list via adb: %w", lastErr)
	}
	return nil, fmt.Errorf("no CSC list found on device")
}

func ReadADBStatus(ctx context.Context) (ADBStatus, error) {
	if _, err := exec.LookPath("adb"); err != nil {
		return ADBStatus{}, fmt.Errorf("adb not found in PATH")
	}
	out, err := runADB(ctx, "shell", `getprop persist.radio.block_atcmd.status; echo ---; v=$(settings get secure rampart_main_switch_enabled 2>/dev/null); if [ -z "$v" ] || [ "$v" = null ]; then v=$(settings get secure rampart_enabled 2>/dev/null); fi; printf '%s\n' "$v"; echo ---; dumpsys activity processes com.sec.bcservice 2>/dev/null | grep -o 'isFrozen=[a-z]*' | head -n 1`)
	if err != nil {
		return ADBStatus{}, err
	}
	return parseADBStatus(out), nil
}

func OpenTestMenu(ctx context.Context) error {
	if _, err := exec.LookPath("adb"); err != nil {
		return fmt.Errorf("adb not found in PATH (needed for --open-test-menu)")
	}
	if focused, err := isTestMenuFocused(ctx); err == nil && focused {
		return nil
	}
	if _, err := runADB(ctx, "shell", fmt.Sprintf("am start -W -a android.intent.action.DIAL -p %s -d 'tel:*%%230*'", dialerPackage)); err != nil {
		return fmt.Errorf("launch Samsung dialer via adb: %w", err)
	}
	dumpCmd := fmt.Sprintf("uiautomator dump %s >/dev/null && cat %s; rm -f %s", uiDumpRemotePath, uiDumpRemotePath, uiDumpRemotePath)
	xmlDump, err := runADB(ctx, "shell", dumpCmd)
	if err != nil {
		return fmt.Errorf("dump dialer UI via adb: %w", err)
	}
	x, y, ok := parsePoundCenter(xmlDump)
	if !ok {
		return fmt.Errorf("could not locate '#' button (%s) in Samsung dialer; unlock the screen and try again", dialerPoundID)
	}
	if _, err := runADB(ctx, "shell", fmt.Sprintf("input tap %d %d", x, y)); err != nil {
		return fmt.Errorf("tap '#' in Samsung dialer: %w", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if focused, err := isTestMenuFocused(ctx); err == nil && focused {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(250 * time.Millisecond):
		}
	}
	return fmt.Errorf("test menu (*#0*#) did not open; unlock the screen and check that Auto Blocker is off")
}

func isTestMenuFocused(ctx context.Context) (bool, error) {
	out, err := runADB(ctx, "shell", "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'")
	if err != nil {
		return false, err
	}
	return strings.Contains(out, testMenuPackage), nil
}

func runADB(ctx context.Context, args ...string) (string, error) {
	var stdout, stderr bytes.Buffer
	cmd := exec.CommandContext(ctx, "adb", args...)
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if i := strings.IndexByte(msg, '\n'); i >= 0 {
			msg = msg[:i]
		}
		if msg != "" {
			return "", fmt.Errorf("%s", msg)
		}
		return "", err
	}
	return stdout.String(), nil
}

func parseADBStatus(raw string) ADBStatus {
	parts := strings.SplitN(raw, "---", 3)
	st := ADBStatus{
		BlockATCmd: strings.TrimSpace(parts[0]),
	}
	if len(parts) >= 2 {
		v := strings.TrimSpace(parts[1])
		if v != "" && v != "null" {
			st.AutoBlocker = v
		}
	}
	if len(parts) >= 3 {
		st.BCServiceFrozen = strings.Contains(parts[2], "isFrozen=true")
	}
	return st
}

func parsePoundCenter(xmlDump string) (x, y int, ok bool) {
	dec := xml.NewDecoder(strings.NewReader(xmlDump))
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			return 0, 0, false
		}
		if err != nil {
			return 0, 0, false
		}
		se, isStart := tok.(xml.StartElement)
		if !isStart || se.Name.Local != "node" {
			continue
		}
		var resID, bounds string
		for _, attr := range se.Attr {
			switch attr.Name.Local {
			case "resource-id":
				resID = attr.Value
			case "bounds":
				bounds = attr.Value
			}
		}
		if resID != dialerPoundID {
			continue
		}
		m := boundsPattern.FindStringSubmatch(bounds)
		if len(m) != 5 {
			return 0, 0, false
		}
		x1, _ := strconv.Atoi(m[1])
		y1, _ := strconv.Atoi(m[2])
		x2, _ := strconv.Atoi(m[3])
		y2, _ := strconv.Atoi(m[4])
		return (x1 + x2) / 2, (y1 + y2) / 2, true
	}
}

func parseCSCList(raw string) []string {
	seen := map[string]bool{}
	var codes []string
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		line = strings.TrimPrefix(line, "single/")
		line = strings.TrimPrefix(line, "multi/")
		if ValidCSC(line) && !seen[line] {
			seen[line] = true
			codes = append(codes, line)
		}
	}
	return codes
}
