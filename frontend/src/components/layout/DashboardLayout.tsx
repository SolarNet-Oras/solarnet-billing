import React, { useState } from 'react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import FloatingAiAssistant from '@/components/ai/FloatingAiAssistant';
import MandatoryFieldLocation from '@/components/staff/MandatoryFieldLocation';
import TechnicianTicketAlerts from '@/components/staff/TechnicianTicketAlerts';
import OfflineStatusBanner from './OfflineStatusBanner';
import { useAuth } from '@/hooks/useAuth';
import { isOfflineEligibleUser } from '@/lib/offlineSupport';
import { useFieldMobileLayout } from '@/hooks/useFieldMobileLayout';

interface DashboardLayoutProps {
  children: React.ReactNode;
  headerTitle?: string;
  headerSubtitle?: string;
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({ children, headerTitle, headerSubtitle }) => {
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(false);
  const { user } = useAuth();
  const fieldMobileMode = useFieldMobileLayout(isOfflineEligibleUser(user));

  return (
    <div className="flex min-h-screen min-w-0 bg-background">
      {/* Sidebar */}
      <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} mobileMode={fieldMobileMode} />

      {/* Main content */}
      <div className={`flex min-h-screen min-w-0 flex-1 flex-col ${fieldMobileMode ? '' : 'lg:ml-64'}`}>
        {/* Header */}
          <Header onMenuClick={() => setSidebarOpen(true)} title={headerTitle} subtitle={headerSubtitle} mobileMode={fieldMobileMode} />
        <OfflineStatusBanner mobileMode={fieldMobileMode} />

        {/* Page content */}
        <main className={`min-w-0 flex-1 overflow-x-hidden ${fieldMobileMode ? 'p-3' : 'p-3 sm:p-4 md:p-5 lg:p-7 xl:p-8'}`}>
          {children}
        </main>
      </div>

      {/* Floating AI Assistant — appears on every authenticated page */}
      <FloatingAiAssistant />
      <MandatoryFieldLocation />
      <TechnicianTicketAlerts />
    </div>
  );
};
