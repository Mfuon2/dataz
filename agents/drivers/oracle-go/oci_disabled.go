//go:build !oci

package main

import (
	"database/sql"
	"database/sql/driver"
	"errors"
)

// ociBuildEnabled reports whether this binary includes OCI (thick) support:
// the thin build (default, cross-platform, CGO_ENABLED=0) does not.
func ociBuildEnabled() bool { return false }

func plDebugNativeOCINumber(string) (interface{}, error) {
	return nil, errors.New("this Oracle agent build does not include OCI NUMBER support")
}

func plDebugNativeOCILobInput(plDebugLobInput, bool) (interface{}, error) {
	return nil, errors.New("this Oracle agent build does not include OCI LOB support")
}

func newPLDebugOCILobOutput(bool) (*plDebugLobOutput, error) {
	return nil, errors.New("this Oracle agent build does not include OCI LOB support")
}

func newPLDebugOCIClobOutput() (*plDebugClobOutput, error) {
	return nil, errors.New("this Oracle agent build does not include OCI CLOB support")
}

func configurePLDebugOCIStatement(driver.Stmt) error { return nil }

func newPLDebugOCIConnector(params connectParams) (driver.Connector, error) {
	return nil, errors.New("this Oracle agent build does not include OCI support")
}

// openOCIDB returns a clear error in binaries built without the `oci` tag.
//
// Connection errors reach the frontend verbatim, so say which driver to install instead of
// an obscure missing-driver error.
func openOCIDB(params connectParams) (*sql.DB, error) {
	return nil, errors.New(
		"this Oracle agent build does not include OCI support; install the oracle-oci driver (Windows) to use the OCI (thick) mode",
	)
}
