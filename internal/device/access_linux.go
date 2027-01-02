//go:build linux

package device

import "golang.org/x/sys/unix"

func PortAccessible(path string) error {
	return unix.Access(path, unix.R_OK|unix.W_OK)
}
