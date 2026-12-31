import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { DashboardPage } from './Dashboard';
import '../style.css';
import './dashboard.css';

createRoot(document.getElementById('root')!).render(
	<StrictMode>
		<div className="atmo" aria-hidden="true" />
		<DashboardPage />
	</StrictMode>,
);
