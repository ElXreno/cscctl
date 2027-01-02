//go:build !windows

package device

func appendExtraPorts(ports []Port) []Port {
	return ports
}
