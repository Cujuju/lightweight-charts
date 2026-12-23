function interactionsToPerform() {
	return [];
}

let chart;
let series;
let data;

function checkBase(expected) {
	const scale = chart.timeScale();
	const actual = scale.getVisibleLogicalRange().to - scale.scrollPosition();
	if (Math.abs(actual - expected) > 1e-6) {
		throw new Error(`Expected base ${expected}, got ${actual}`);
	}
}

function beforeInteractions(container) {
	chart = LightweightCharts.createChart(container);
	series = chart.addSeries(LightweightCharts.LineSeries);
	data = Array.from({ length: 110 }, (_, time) => time < 100 ? { time, value: time } : { time });
	series.setData(data, { baseTime: 104 });
	return new Promise(resolve => requestAnimationFrame(resolve));
}

async function afterInteractions() {
	checkBase(104);
	const scale = chart.timeScale();
	scale.setBaseTime(105);
	checkBase(105);
	if (series.dataByIndex(105) !== null || chart.panes()[0].getSeries().length !== 1) {
		throw new Error('A time anchor must not create a price or a series');
	}
	const other = chart.addSeries(LightweightCharts.LineSeries, {}, 1);
	other.setData([{ time: 107, value: 1 }]);
	checkBase(107);
	chart.removeSeries(other);
	checkBase(105);
	scale.setBaseTime(105.5);
	checkBase(99);
	series.setData(data, { baseTime: 106 });
	checkBase(106);
	series.setData(data, { baseTime: null });
	checkBase(99);
	scale.setBaseTime(106);
	scale.scrollToPosition(-30, false);
	await new Promise(resolve => requestAnimationFrame(resolve));
	const right = scale.getVisibleRange().to;
	// A prepend also replaces the old anchor slot. Observers must see the final base.
	const replacement = [{ time: -1, value: 0 }, ...data.filter(point => point.time !== 106)];
	series.subscribeDataChanged(() => checkBase(107));
	series.setData(replacement, { baseTime: 107 });
	await new Promise(resolve => requestAnimationFrame(resolve));
	if (scale.getVisibleRange().to !== right) {
		throw new Error('Replacing the anchor during a prepend moved history');
	}
}
