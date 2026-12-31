import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { StatsPage } from './Stats';
import '../style.css';
import '../dashboard/dashboard.css';
import './stats.css';

createRoot(document.getElementById('root')!).render(
	<StrictMode>
		<div className="atmo" aria-hidden="true" />
		<StatsPage />
	</StrictMode>,
);
