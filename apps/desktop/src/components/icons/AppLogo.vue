<script setup lang="ts">
import { computed } from "vue";
import { useTheme } from "@/composables/useTheme";
import { useSettingsStore } from "@/stores/settingsStore";
import { webPath } from "@/lib/common/webPath";

const settingsStore = useSettingsStore();
const { isDark } = useTheme();
const isBlackLogo = computed(() => settingsStore.desktopSettings.icon_theme === "black");
const logoSrc = computed(() => webPath(isBlackLogo.value ? "/logo-black.png" : isDark.value ? "/branding/mark-dark.svg" : "/branding/mark-light.svg"));
</script>

<template>
  <img :src="logoSrc" alt="dataz" :class="isBlackLogo ? 'dark:invert' : ''" />
</template>
