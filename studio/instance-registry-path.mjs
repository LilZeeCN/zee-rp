import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const INSTANCE_REGISTRY_PATH = join(process.platform === 'win32' ? tmpdir() : '/tmp', 'zee-rp-studio-instances.json');
