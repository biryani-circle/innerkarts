// The debugging login: this name with this password may take any weapon. Other players only see a nickname.
import { isSuperName } from '../shared/setup.js';

const PASSWORD = process.env.SUPER_PASSWORD || 'super user';
export const isSuperUser = (name, password) => isSuperName(name) && password === PASSWORD;
