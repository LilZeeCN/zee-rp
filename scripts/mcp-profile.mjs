export const DEFAULT_MCP_PROFILE = 'author';

export const PROFILE_GUIDES = Object.freeze({
  author: '默认创作工具含审图、指针验收、原生检查。',
  studio: '画布审校与协作工具含 studio_design / studio_scenario / studio_stage / studio_media / studio_merge。',
  core: 'RP/1 与原生编辑工具含 axure_open / axure_save / rp_inspect / rp_patch / rp_command / diagnose_prototype / sync_prototype / generate_from_image / prototype_recipe。',
  full: '完整兼容档（30 工具）：暴露全部工具。',
});

// Existing strict installations keep their original direct allowlist.
const strictAuthor = new Set([
  'generate_prototype', 'revise_prototype', 'export_prototype', 'verify_prototype',
  'gui_roundtrip', 'runtime_info', 'jobs',
  'studio_open_project', 'studio_describe', 'studio_inspect', 'studio_command',
  'studio_screenshot', 'studio_export', 'studio_history', 'studio_operations',
]);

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
  author: new Set([...strictAuthor, 'studio_design', 'studio_scenario', 'rp_inspect']),
};

export function resolveMcpProfile(profile) {
  const name = String(profile || process.env.ZEE_MCP_PROFILE || DEFAULT_MCP_PROFILE).trim().toLowerCase();
  if (!Object.hasOwn(MCP_PROFILES, name)) {
    throw Object.assign(new Error(`未知 MCP profile "${name}"；可选：${Object.keys(MCP_PROFILES).join(', ')}`), { code: 'E_MCP_PROFILE' });
  }
  return name;
}

export function profileTools(profile, strict = process.env.ZEE_MCP_STRICT_PROFILE === '1') {
  return strict && profile === 'author' ? strictAuthor : MCP_PROFILES[profile];
}

export function describeMcpProfile(profile, allToolNames = [], strict = process.env.ZEE_MCP_STRICT_PROFILE === '1') {
  const activeProfile = resolveMcpProfile(profile);
  const allow = profileTools(activeProfile, strict);
  const hiddenTools = allow ? allToolNames.filter(name => !allow.has(name)).sort() : [];
  const discovery = Boolean(allow && !strict);
  const profileGuide = strict && allow ? '严格模式仅可调用当前清单内的工具。'
    : PROFILE_GUIDES[activeProfile] + (discovery ? ' 用 discover_tools 查询其余能力，invoke_tool 在本会话执行。' : '');
  return {
    activeProfile,
    defaultProfile: DEFAULT_MCP_PROFILE,
    availableProfiles: Object.keys(MCP_PROFILES),
    profileGuide,
    discovery,
    strictProfile: strict,
    hiddenTools,
    hiddenToolCount: hiddenTools.length,
  };
}
