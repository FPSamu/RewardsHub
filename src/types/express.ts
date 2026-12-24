import { User } from '../models/user';
import { ILocation } from '../models/business.model';

/**
 * Business DTO interface (matches the structure returned by business service)
 */
export interface Business {
  id: string;
  username: string;
  email: string;
  registeredWithGoogle: boolean;
  hasBranchPassword: boolean;
  status: 'active' | 'inactive';
  address?: string;
  locations?: ILocation[];
  createdAt: string;
  logoUrl?: string;
  category?: string;
  timezone: string;
  isVerified: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: User;
      business?: Business;
      /** Solo en /platform-admin/*, puesto por requirePlatformAdmin */
      platformAdmin?: { uid: string };
    }
  }
}

export { };
