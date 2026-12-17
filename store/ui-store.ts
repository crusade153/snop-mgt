import { create } from 'zustand';
import type { InventoryUnitMode } from '@/lib/inventory-units';

type UnitMode = Exclude<InventoryUnitMode, 'SIK'>;
// ✅ [변경] 명칭 변경: FBH -> LOGISTICS (물류센터)
type InventoryViewMode = 'ALL' | 'PLANT' | 'LOGISTICS';

interface UiState {
  unitMode: UnitMode;
  inventoryServingMode: boolean;
  inventoryViewMode: InventoryViewMode;
  mobileMenuOpen: boolean;
  sidebarCollapsed: boolean;
  favoritesOnly: boolean;

  toggleUnitMode: () => void;
  setUnitMode: (mode: InventoryUnitMode) => void;
  setInventoryViewMode: (mode: InventoryViewMode) => void;
  setMobileMenuOpen: (open: boolean) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebarCollapsed: () => void;
  setFavoritesOnly: (v: boolean) => void;
}

export const useUiStore = create<UiState>((set) => ({
  unitMode: 'BASE',
  inventoryServingMode: false,
  inventoryViewMode: 'ALL',
  mobileMenuOpen: false,
  sidebarCollapsed: false,
  favoritesOnly: false,

  toggleUnitMode: () => set((state) => ({
    unitMode: state.unitMode === 'BASE' ? 'BOX' : 'BASE',
    inventoryServingMode: false,
  })),

  setUnitMode: (mode) => set(mode === 'SIK'
    ? { inventoryServingMode: true }
    : { unitMode: mode, inventoryServingMode: false }),
  setInventoryViewMode: (mode) => set({ inventoryViewMode: mode }),
  setMobileMenuOpen: (open) => set({ mobileMenuOpen: open }),
  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),
  toggleSidebarCollapsed: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setFavoritesOnly: (v) => set({ favoritesOnly: v }),
}));

export const selectInventoryUnitMode = (state: UiState): InventoryUnitMode =>
  state.inventoryServingMode ? 'SIK' : state.unitMode;
