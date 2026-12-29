# Message Queue Admin Components

UI components for message queue administration.

## Components

- **MqAdminConsole.vue** - main console shell
- **TenantsPanel.vue** - tenant management
- **NamespacesPanel.vue** - namespace management
- **TopicsPanel.vue** - topic management
- **SubscriptionsPanel.vue** - subscription management
- **MonitoringPanel.vue** - monitoring and statistics

## Usage

```vue
<template>
  <MqAdminConsole :connection-id="connectionId" />
</template>

<script setup lang="ts">
import MqAdminConsole from "@/components/mq/MqAdminConsole.vue";

const connectionId = "your-mq-connection-id";
</script>
```

## Documentation

See `docs/mq-index.md` for full documentation.
