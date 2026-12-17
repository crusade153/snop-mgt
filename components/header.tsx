'use client';

import { Calendar, RefreshCw, Box, Layers, Factory, Warehouse, Building, Menu, Star } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useDateStore } from '@/store/date-store';
import { selectInventoryUnitMode, useUiStore } from '@/store/ui-store';
import { INVENTORY_UNIT_LABELS } from '@/lib/inventory-units';
import { useQueryClient } from '@tanstack/react-query';
import { useFavorites } from '@/hooks/use-favorites';
import { OnlineUsersBadge } from '@/components/online-users';

const UNIT_OPTIONS = [
  { mode: 'BASE', icon: Layers, selectedColor: 'text-blue-700' },
  { mode: 'BOX', icon: Box, selectedColor: 'text-orange-700' },
  { mode: 'SIK', icon: null, selectedColor: 'text-emerald-700' },
] as const;

export default function Header() {
  const pathname = usePathname();
  const supportsServing = pathname === '/sales-report' || pathname === '/stock' || pathname === '/dashboard' ||
    pathname === '/favorites' || pathname.startsWith('/product/');
  const { startDate, endDate, setRange } = useDateStore();
  const ui = useUiStore();
  const {
    setUnitMode,
    inventoryViewMode,
    setInventoryViewMode,
    setMobileMenuOpen,
    sidebarCollapsed,
    setSidebarCollapsed,
    favoritesOnly,
    setFavoritesOnly,
  } = ui;
  const activeUnit = supportsServing ? selectInventoryUnitMode(ui) : ui.unitMode;
  const queryClient = useQueryClient();
  const { favorites } = useFavorites();

  const handleRefresh = () => {
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    queryClient.invalidateQueries({ queryKey: ['inventory-analysis'] }); // 재고 분석 쿼리도 무효화
  };

  return (
    <header className={`fixed top-0 right-0 left-0 h-[60px] z-40 flex items-center justify-between gap-2 px-4 lg:px-6 bg-white border-b border-neutral-200 transition-[left] duration-300 ${
      sidebarCollapsed ? 'lg:left-0' : 'lg:left-[240px]'
    }`}>
      <div className="flex items-center gap-3">
        {/* 모바일 햄버거 버튼 */}
        <button
          onClick={() => setMobileMenuOpen(true)}
          className="lg:hidden p-2 rounded hover:bg-neutral-100 text-neutral-600"
          aria-label="모바일 메뉴 열기"
        >
          <Menu size={20} />
        </button>
        {sidebarCollapsed && (
          <button
            onClick={() => setSidebarCollapsed(false)}
            className="hidden lg:flex p-2 rounded-md hover:bg-neutral-100 text-neutral-600 transition-colors"
            aria-label="사이드바 펼치기"
            title="사이드바 펼치기"
          >
            <Menu size={20} />
          </button>
        )}
        <h2 className="text-lg font-bold text-neutral-900 hidden sm:block">Biz-Control Tower</h2>
        <OnlineUsersBadge />
      </div>

      <div className="flex min-w-0 items-center gap-4 overflow-x-auto whitespace-nowrap">
        {/* 재고 뷰 모드 컨트롤러 (플랜트 / 물류센터) */}
        <div className="flex bg-neutral-100 p-1 rounded-lg border border-neutral-200">
            <button
                onClick={() => setInventoryViewMode('PLANT')}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-md transition-all ${
                    inventoryViewMode === 'PLANT' ? 'bg-white shadow text-blue-700' : 'text-neutral-500 hover:text-neutral-700'
                }`}
            >
                <Factory size={14}/> 플랜트
            </button>
            <button
                onClick={() => setInventoryViewMode('LOGISTICS')}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-md transition-all ${
                    inventoryViewMode === 'LOGISTICS' ? 'bg-white shadow text-purple-700' : 'text-neutral-500 hover:text-neutral-700'
                }`}
            >
                <Warehouse size={14}/> 물류센터
            </button>
            <button
                onClick={() => setInventoryViewMode('ALL')}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-md transition-all ${
                    inventoryViewMode === 'ALL' ? 'bg-white shadow text-green-700' : 'text-neutral-500 hover:text-neutral-700'
                }`}
            >
                <Building size={14}/> 통합(All)
            </button>
        </div>

        {/* 즐겨 보기 / 전체 보기 토글 */}
        <div className="flex bg-neutral-100 p-1 rounded-lg border border-neutral-200">
            <button
                onClick={() => setFavoritesOnly(false)}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-md transition-all ${
                    !favoritesOnly ? 'bg-white shadow text-neutral-700' : 'text-neutral-500 hover:text-neutral-700'
                }`}
            >
                <Layers size={14}/> 전체
            </button>
            <button
                onClick={() => setFavoritesOnly(true)}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold rounded-md transition-all ${
                    favoritesOnly ? 'bg-white shadow text-yellow-600' : 'text-neutral-500 hover:text-neutral-700'
                }`}
            >
                <Star size={14} fill={favoritesOnly ? '#CA8A04' : 'none'} className={favoritesOnly ? 'text-yellow-600' : 'text-neutral-400'}/> 즐겨 보기{favorites.length > 0 ? ` (${favorites.length})` : ''}
            </button>
        </div>

        {/* 날짜 조회 컨트롤 */}
        <div className="flex items-center gap-2 bg-neutral-50 px-3 py-1.5 rounded-lg border border-neutral-200">
          <Calendar size={14} className="text-neutral-500" />
          <input 
            type="date" 
            value={startDate}
            onChange={(e) => setRange(e.target.value, endDate)}
            className="bg-transparent text-xs font-bold text-neutral-700 outline-none w-[90px] cursor-pointer"
          />
          <span className="text-neutral-400 text-xs">~</span>
          <input 
            type="date" 
            value={endDate}
            onChange={(e) => setRange(startDate, e.target.value)}
            className="bg-transparent text-xs font-bold text-neutral-700 outline-none w-[90px] cursor-pointer"
          />
          <div className="w-[1px] h-3 bg-neutral-300 mx-1"></div>
          <button 
            onClick={handleRefresh}
            className="flex items-center gap-1 text-xs font-bold text-primary-blue hover:text-blue-700 transition-colors active:scale-95"
          >
            <RefreshCw size={12} /> 조회
          </button>
        </div>

        {/* 단위 변환 토글 */}
        <div role="group" aria-label="수량 단위" className="order-first flex shrink-0 rounded-lg bg-neutral-100 p-1 2xl:order-none">
          {UNIT_OPTIONS.filter(({ mode }) => mode !== 'SIK' || supportsServing).map(({ mode, icon: Icon, selectedColor }) => (
            <button
              key={mode}
              type="button"
              onClick={() => setUnitMode(mode)}
              aria-pressed={activeUnit === mode}
              title={mode === 'SIK' ? '식 (SIK)' : undefined}
              className={`flex items-center justify-center gap-1 rounded px-2.5 py-1 text-xs font-bold whitespace-nowrap ${
                activeUnit === mode ? `bg-white shadow-sm ${selectedColor}` : 'text-neutral-500 hover:text-neutral-700'
              }`}
            >
              {Icon && <Icon size={14} />}
              {INVENTORY_UNIT_LABELS[mode]}
            </button>
          ))}
        </div>

      </div>
    </header>
  );
}
