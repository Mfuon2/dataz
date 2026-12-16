# Salesforce connection

Salesforce connections use SOQL and the Salesforce API. Use the instance and authentication method approved by your Salesforce administrator. Check that the authenticated user can access the target objects and fields.

When testing a driver change, connect to a sandbox organization and run a small read-only query. Refresh expired credentials through the configured OAuth flow. Keep tokens, org IDs and customer records out of test output.
