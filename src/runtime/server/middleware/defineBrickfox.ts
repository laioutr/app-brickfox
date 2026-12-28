import { defineOrchestr } from '#imports';
import { BRICKFOX_APP } from '../settings';

export const defineBrickfox = defineOrchestr.meta({ app: BRICKFOX_APP, label: 'brickfox' });
