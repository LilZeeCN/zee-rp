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
    'prototype_recipe', 'diagnose_prototype', 'sync_prototype', 'generate_from_image',
    'axure_open', 'axure_save', 'runtime_info', 'gui_roundtrip', 'jobs',
    'studio_open_project', 'studio_describe', 'studio_command', 'studio_inspect',
    'studio_screenshot', 'studio_export', 'studio_history', 'studio_stage',
    'studio_design', 'studio_scenario', 'studio_media', 'studio_merge', 'studio_operations',
  ]),
};

export function resolveMcpProfile(profile) {
  const name = String(profile || process.env.ZEE_MCP_PROFILE || 'full').trim().toLowerCase();
  if (!Object.hasOwn(MCP_PROFILES, name)) {
    throw Object.assign(new Error(`未知 MCP profile "${name}"；可选：${Object.keys(MCP_PROFILES).join(', ')}`), { code: 'E_MCP_PROFILE' });
  }
  return name;
}
