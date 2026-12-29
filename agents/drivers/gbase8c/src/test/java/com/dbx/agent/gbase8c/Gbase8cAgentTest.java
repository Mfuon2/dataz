package com.dbx.agent.gbase8c;

import com.dbx.agent.ConnectParams;
import com.dbx.agent.DatabaseAgent;
import com.dbx.agent.test.JdbcFakeExecutionBehaviorTest;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

class Gbase8cAgentTest extends JdbcFakeExecutionBehaviorTest {
    @Override
    protected DatabaseAgent createAgent() {
        return new Gbase8cAgent();
    }

    @Override
    protected String resultSetSql() {
        return "CALL sample_proc()";
    }

    @Test
    void buildsTheVendorJdbcUrlFromTheConnectionFields() {
        // The vendor driver only accepts jdbc:gbase8c:// and com.gbase8c.Driver (jdbc:postgresql:// is
        // rejected and the jar has no Maven coordinates), so the URL template and driver class are this integration's public contract.
        ConnectParams params = new ConnectParams("10.1.2.3", 5432, "warehouse", "gbase", "secret", "", "", false);

        Assertions.assertEquals("jdbc:gbase8c://10.1.2.3:5432/warehouse", Gbase8cAgent.GBASE8C_PROFILE.buildUrl(params));
        Assertions.assertEquals("com.gbase8c.Driver", Gbase8cAgent.GBASE8C_PROFILE.getDriverClass());
    }
}
