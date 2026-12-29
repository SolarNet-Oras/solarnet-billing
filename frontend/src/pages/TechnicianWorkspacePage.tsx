import { Navigate, useParams } from 'react-router-dom';
import TechnicianDashboardPage, { type TechnicianWorkspaceTab } from '@/pages/TechnicianDashboardPage';

const workspaceTabs: TechnicianWorkspaceTab[] = ['map', 'traffic', 'tickets', 'application', 'register'];

export default function TechnicianWorkspacePage(): React.JSX.Element {
  const { section } = useParams<{ section: string }>();

  if (!section || !workspaceTabs.includes(section as TechnicianWorkspaceTab)) {
    return <Navigate to="/dashboard" replace />;
  }

  return <TechnicianDashboardPage dedicatedTab={section as TechnicianWorkspaceTab} />;
}
