export const DEFAULT_MCP_PROFILE = 'author';

export const PROFILE_GUIDES = Object.freeze({
  author: '默认日常创作档（15 工具）：新稿/改稿、Studio 核心编辑/历史/截图/导出、官方导出/浏览器验证、异步任务与事件。',
  studio: '深度画布审校与协作档（17 工具）：补齐 studio_design / studio_scenario / studio_stage / studio_media / studio_merge。',
  core: 'RP/1 与底层 .rp 手术编辑档（16 工具）：补齐 axure_open / axure_save / rp_inspect / rp_patch / rp_command / diagnose_prototype / sync_prototype / generate_from_image / prototype_recipe。',
  full: '完整兼容档（30 工具）：暴露全部工具。',
});

export const MCP_PROFILES = {
  full: null,
  core: new Set([
    'generate_prototype', 'revise_prototype', 'export_prototype', 'verify_prototype',
    'prototype_recipe', 'diagnose_prototype', 'sync_prototype', 'generate_from_image',
    'axure_open', 'axure_save', 'rp_inspect', 'rp_patch', 'rp_command',
    'runtime_info', 'gui_roundtrip', 'jobs',
  ]),
  studio: new Set([
    'studio_open_project', 'studio_describe', 'studio_command', 'studio_inspect',
    'studio_screenshot', 'studio_export', 'studio_history', 'studio_stage',
    'studio_design', 'studio_scenario', 'studio_media', 'studio_merge', 'studio_operations',
    'export_prototype', 'verify_prototype', 'gui_roundtrip', 'runtime_info',
  ]),
  author: new Set([
    'generate_prototype', 'revise_prototype', 'export_prototype', 'verify_prototype',
    'gui_roundtrip', 'runtime_info', 'jobs',
    'studio_open_project', 'studio_describe', 'studio_inspect', 'studio_command',
    'studio_screenshot', 'studio_export', 'studio_history', 'studio_operations',
  ]),
};

export function resolveMcpProfile(profile) {
  const name = String(profile || process.env.ZEE_MCP_PROFILE || DEFAULT_MCP_PROFILE).trim().toLowerCase();
  if (!Object.hasOwn(MCP_PROFILES, name)) {
    throw Object.assign(new Error(`未知 MCP profile "${name}"；可选：${Object.keys(MCP_PROFILES).join(', ')}`), { code: 'E_MCP_PROFILE' });
  }
  return name;
}

export function recommendProfileForTool(toolName) {
  if (MCP_PROFILES.studio?.has(toolName)) return 'studio';
  if (MCP_PROFILES.core?.has(toolName)) return 'core';
  return 'full';
}

export function describeMcpProfile(profile, allToolNames = []) {
  const activeProfile = resolveMcpProfile(profile);
  const allow = MCP_PROFILES[activeProfile];
  const hiddenTools = allow ? allToolNames.filter(name => !allow.has(name)).sort() : [];
  return {
    activeProfile,
    defaultProfile: DEFAULT_MCP_PROFILE,
    availableProfiles: Object.keys(MCP_PROFILES),
    profileGuide: PROFILE_GUIDES[activeProfile] ?? PROFILE_GUIDES.full,
    hiddenTools,
    hiddenToolCount: hiddenTools.length,
  };
}
