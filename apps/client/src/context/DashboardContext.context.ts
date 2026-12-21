import { createContext } from 'react';
import type { DashboardContextType } from './DashboardContext.types';

export const DashboardContext = createContext<DashboardContextType | undefined>(undefined);
