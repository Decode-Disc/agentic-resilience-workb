// Tests run as a deployment that declares its SEC client identity. A missing-configuration test stubs SEC_USER_AGENT to "", and vi.unstubAllEnvs restores this value.
process.env.SEC_USER_AGENT = "Workbench test fixture sec-test@example.test";
