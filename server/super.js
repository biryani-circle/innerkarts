// The debugging login: this name with this password may take any weapon. Other players only see a nickname.
import { isSuperName } from '../shared/setup.js';

// Never on Render, where everyone plays. DEBUG_TOOLS=1 or 0 overrides that.
export const DEBUG_TOOLS = process.env.DEBUG_TOOLS ? process.env.DEBUG_TOOLS === '1' : !process.env.RENDER;
const PASSWORD = process.env.SUPER_PASSWORD || 'super user';
export const isSuperUser = (name, password) => DEBUG_TOOLS && isSuperName(name) && password === PASSWORD;
