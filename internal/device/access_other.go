//go:build !linux

package device

func PortAccessible(string) error {
	return nil
}
