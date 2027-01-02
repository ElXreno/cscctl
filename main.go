package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/ElXreno/cscctl/internal/at"
	"github.com/ElXreno/cscctl/internal/device"
)

const version = "0.4.1" // x-release-please-version

func main() {
	if err := rootCmd().Execute(); err != nil {
		os.Exit(1)
	}
}

func rootCmd() *cobra.Command {
	root := &cobra.Command{
		Use:          "cscctl",
		Short:        "Samsung Galaxy CSC changer for Linux (no flash, no root, no wipe)",
		Version:      version,
		SilenceUsage: true,
	}
	root.AddCommand(infoCmd(), listCmd(), portsCmd(), setCmd(), doctorCmd())
	return root
}

type conn struct {
	port         string
	verbose      bool
	timeout      time.Duration
	openTestMenu bool
}

func addConnFlags(cmd *cobra.Command) *conn {
	c := &conn{}
	cmd.Flags().StringVar(&c.port, "port", "", "serial port (default: autodetect Samsung VID 04e8)")
	cmd.Flags().BoolVar(&c.verbose, "verbose", false, "log every AT command sent and received")
	cmd.Flags().DurationVar(&c.timeout, "timeout", 6*time.Second, "per-command response timeout")
	cmd.Flags().BoolVar(&c.openTestMenu, "open-test-menu", false, "open *#0*# test menu via adb before connecting")
	return c
}

func (c *conn) open() (*at.Client, error) {
	if c.openTestMenu {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := device.OpenTestMenu(ctx); err != nil {
			return nil, err
		}
	}
	name := c.port
	if name == "" {
		detected, err := device.DetectSamsungPort()
		if err != nil {
			return nil, err
		}
		name = detected
	}
	return at.Open(name, c.timeout, c.logger())
}

func (c *conn) logger() at.Logger {
	if !c.verbose {
		return nil
	}
	return func(format string, args ...any) {
		fmt.Fprintf(os.Stderr, "  "+format+"\n", args...)
	}
}

func infoCmd() *cobra.Command {
	cmd := &cobra.Command{
		Use:   "info",
		Short: "Read device info (model, active CSC, IMEI) via AT+DEVCONINFO",
		Args:  cobra.NoArgs,
	}
	c := addConnFlags(cmd)
	cmd.RunE = func(_ *cobra.Command, _ []string) error {
		client, err := c.open()
		if err != nil {
			return err
		}
		info, err := device.NewChanger(client).ReadInfo()
		if err != nil {
			return err
		}
		printInfo(info)
		return nil
	}
	return cmd
}

func listCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "List the CSCs bundled on the device (requires adb)",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			codes, err := device.AvailableCSCs(ctx)
			if err != nil {
				return err
			}
			sort.Strings(codes)
			fmt.Printf("%d CSCs available on device:\n", len(codes))
			for _, row := range columns(codes, 8) {
				fmt.Println(row)
			}
			return nil
		},
	}
}

func portsCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "ports",
		Short: "List serial ports and flag the Samsung modem",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			ports, err := device.ListPorts()
			if err != nil {
				return err
			}
			if len(ports) == 0 {
				fmt.Println("no serial ports found")
				return nil
			}
			for _, p := range ports {
				tag := ""
				if p.IsSamsung {
					tag = "  <- Samsung modem"
				}
				fmt.Printf("%-16s VID:PID %s:%s  %s%s\n", p.Name, dash(p.VID), dash(p.PID), dash(p.Product), tag)
			}
			return nil
		},
	}
}

func setCmd() *cobra.Command {
	var (
		dryRun    bool
		assumeYes bool
		reboot    bool
	)
	cmd := &cobra.Command{
		Use:   "set <CSC>",
		Short: "Change the active CSC, e.g. cscctl set XXV",
		Args:  cobra.ExactArgs(1),
	}
	c := addConnFlags(cmd)
	cmd.Flags().BoolVar(&dryRun, "dry-run", false, "print the AT sequence without sending it")
	cmd.Flags().BoolVar(&assumeYes, "yes", false, "skip the confirmation prompt")
	cmd.Flags().BoolVar(&reboot, "reboot", true, "reboot the device after a successful change")
	cmd.RunE = func(_ *cobra.Command, args []string) error {
		csc := strings.ToUpper(strings.TrimSpace(args[0]))
		if !device.ValidCSC(csc) {
			return fmt.Errorf("invalid CSC %q (must be 3 letters, e.g. XXV)", csc)
		}
		if dryRun {
			device.PrintPlan(csc, reboot)
			return nil
		}

		client, err := c.open()
		if err != nil {
			return err
		}
		ch := device.NewChanger(client)

		before, err := ch.ReadInfo()
		if err != nil {
			fmt.Fprintln(os.Stderr, "warning: could not read current device info:", err)
		} else {
			printInfo(before)
			if before.CSC == csc {
				fmt.Printf("device is already on CSC %s; nothing to do\n", csc)
				return nil
			}
		}

		if !assumeYes {
			fmt.Printf("\nChange active CSC %s -> %s on %s? [y/N] ", dash(before.CSC), csc, client.Name())
			if !confirm() {
				return fmt.Errorf("aborted")
			}
		}

		if err := ch.SetCSC(csc); err != nil {
			return err
		}
		fmt.Printf("CSC set to %s\n", csc)

		if reboot {
			fmt.Println("rebooting device...")
			if err := ch.Reboot(); err != nil {
				fmt.Fprintln(os.Stderr, "note: auto-reboot may not have applied, reboot manually:", err)
			}
		} else {
			fmt.Println("skipping reboot; reboot manually to finalize the change")
		}
		fmt.Printf("Done. After reboot, 'cscctl info' should show %s.\n", csc)
		return nil
	}
	return cmd
}

func doctorCmd() *cobra.Command {
	return &cobra.Command{
		Use:   "doctor",
		Short: "Run preflight checks and print the on-phone setup steps",
		Args:  cobra.NoArgs,
		RunE: func(_ *cobra.Command, _ []string) error {
			port, portErr := device.DetectSamsungPort()
			if portErr == nil {
				fmt.Printf("[ok] Samsung serial port: %s\n", port)
			} else {
				fmt.Printf("[--] %v\n", portErr)
			}
			if runtime.GOOS == "linux" {
				if portErr == nil {
					if accessErr := device.PortAccessible(port); accessErr == nil {
						fmt.Printf("[ok] serial port %s is accessible\n", port)
					} else {
						fmt.Printf("[--] cannot access %s (%v); add your user to 'dialout' or 'uucp', add a udev uaccess rule, or run with sudo\n", port, accessErr)
					}
				} else {
					switch {
					case inGroup("dialout"):
						fmt.Println("[ok] user is in the 'dialout' group")
					case inGroup("uucp"):
						fmt.Println("[ok] user is in the 'uucp' group")
					default:
						fmt.Println("[--] user is not in 'dialout' or 'uucp' (serial access needs the modem port's group or a udev ACL, or run with sudo)")
					}
				}
			}
			if _, err := exec.LookPath("adb"); err == nil {
				fmt.Println("[ok] adb found (enables 'cscctl list', device checks, and --open-test-menu)")
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer cancel()
				if st, err := device.ReadADBStatus(ctx); err == nil {
					switch st.BlockATCmd {
					case "0":
						fmt.Println("[ok] 3GPP AT commands enabled (persist.radio.block_atcmd.status=0)")
					case "1":
						fmt.Println("[--] 3GPP AT commands disabled (persist.radio.block_atcmd.status=1; enable in Developer options and reboot if info/set fail)")
					}
					switch st.AutoBlocker {
					case "0":
						fmt.Println("[ok] Auto Blocker is off")
					case "1":
						fmt.Println("[--] Auto Blocker is on (blocks *#0*# and may restrict USB AT access)")
					}
					if st.BCServiceFrozen {
						fmt.Println("[--] com.sec.bcservice is frozen (AT+DEVCONINFO may time out; unplug and replug USB cable)")
					}
				} else {
					fmt.Printf("[--] adb device checks skipped (%v)\n", err)
				}
			} else {
				fmt.Println("[--] adb not found (optional, used by 'cscctl list', device checks, and --open-test-menu)")
			}
			fmt.Println()
			fmt.Println("Setup: unlock the phone, enable USB debugging, and connect over USB in File transfer (MTP) mode.")
			fmt.Println("On One UI 9 (or if info returns empty DEVCONINFO / set is rejected), enable")
			fmt.Println("Developer options -> '3GPP AT commands' (requires reboot). If still rejected,")
			fmt.Println("dial *#0*# (or pass --open-test-menu with adb) and keep the test menu open.")
			return nil
		},
	}
}

func confirm() bool {
	var resp string
	if _, err := fmt.Scanln(&resp); err != nil {
		return false
	}
	resp = strings.ToLower(strings.TrimSpace(resp))
	return resp == "y" || resp == "yes"
}

func inGroup(name string) bool {
	u, err := user.Current()
	if err != nil {
		return false
	}
	g, err := user.LookupGroup(name)
	if err != nil {
		return false
	}
	gids, err := u.GroupIds()
	if err != nil {
		return false
	}
	for _, gid := range gids {
		if gid == g.Gid {
			return true
		}
	}
	return false
}

func printInfo(info device.Info) {
	fmt.Println("Device info:")
	fmt.Printf("  Model:      %s\n", dash(info.Model))
	fmt.Printf("  Active CSC: %s\n", dash(info.CSC))
	fmt.Printf("  OMC code:   %s\n", dash(info.OMCCode))
	fmt.Printf("  Serial:     %s\n", dash(info.Serial))
	fmt.Printf("  IMEI:       %s\n", dash(info.IMEI))
	if info.SWVer != "" {
		fmt.Printf("  SW version: %s\n", info.SWVer)
	}
}

func dash(s string) string {
	if strings.TrimSpace(s) == "" {
		return "-"
	}
	return s
}

func columns(items []string, perRow int) []string {
	var rows []string
	for i := 0; i < len(items); i += perRow {
		end := i + perRow
		if end > len(items) {
			end = len(items)
		}
		rows = append(rows, "  "+strings.Join(items[i:end], "  "))
	}
	return rows
}
