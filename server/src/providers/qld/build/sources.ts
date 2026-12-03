// Curated federal ArcGIS layers relevant to Brisbane: ABS (ASGS boundaries + Census/statistics) and
// Geoscience Australia's Digital Atlas of Australia. Each `svc` is a MapServer/FeatureServer; all its feature layers are used.
import { getJson } from './lib.ts';
import type { ArcSpec } from './arcgis.ts';

type Cur = { svc: string; slug: string; title: string; theme: string; description?: string; remote?: boolean };

const ABS = 'https://geo.abs.gov.au/arcgis/rest/services';
const DAA = 'https://services-ap1.arcgis.com/ypkPEy1AmwPKGNNv/arcgis/rest/services';

const asgs = (code: string, title: string, desc: string, remote = false): Cur => ({
  svc: `${ABS}/ASGS2021/${code}/MapServer`, slug: `abs-asgs2021-${code.toLowerCase()}`, title: `ABS ${title} (ASGS 2021)`, theme: 'Boundaries', description: desc, remote,
});
const census = (t: string, title: string, level = 'SA2'): Cur => ({
  svc: `${ABS}/Hosted/ABS_2021_Census_${t}_${level}/FeatureServer`, slug: `abs-census2021-${t.toLowerCase()}-${level.toLowerCase()}`,
  title: `2021 Census ${t}: ${title} by ${level}`, theme: 'Demographics', description: `ABS 2021 Census of Population and Housing, General Community Profile table ${t} (${title}) by ${level}, with boundaries.`,
});
const hosted = (svc: string, slug: string, title: string, theme: string, description: string): Cur => ({ svc: `${ABS}/Hosted/${svc}/FeatureServer`, slug, title, theme, description });
const daa = (svc: string, slug: string, title: string, theme: string, description: string, remote = false): Cur => ({ svc: `${DAA}/${svc}/FeatureServer`, slug, title, theme, description, remote });

const ABS_LAYERS: Cur[] = [
  asgs('MB', 'Mesh Blocks', 'Mesh Blocks are the smallest geographic areas defined by the ABS (residential, commercial, parkland etc.).', true),
  asgs('SA1', 'Statistical Areas Level 1', 'SA1s are the smallest areas for which most Census data is released (~200-800 people).'),
  asgs('SA2', 'Statistical Areas Level 2', 'SA2s are medium-sized general purpose areas representing communities (~3,000-25,000 people).'),
  asgs('SA3', 'Statistical Areas Level 3', 'SA3s group SA2s into regional areas of 30,000-130,000 people.'),
  asgs('SA4', 'Statistical Areas Level 4', 'SA4s are the largest sub-state regions in the main ABS structure, used for labour force data.'),
  asgs('GCCSA', 'Greater Capital City Statistical Areas', 'Greater Capital City Statistical Areas, including Greater Brisbane.'),
  asgs('LGA', 'Local Government Areas', 'ABS approximation of gazetted local government area boundaries.'),
  asgs('SAL', 'Suburbs and Localities', 'ABS Suburbs and Localities (approximating gazetted suburbs).'),
  asgs('POA', 'Postal Areas', 'ABS approximation of Australia Post postcodes.'),
  asgs('CED', 'Commonwealth Electoral Divisions', 'Federal electoral divisions as at the 2021 Census.'),
  asgs('SED', 'State Electoral Divisions', 'State electoral divisions as at the 2021 Census.'),
  asgs('UCL', 'Urban Centres and Localities', 'Urban Centres and Localities: concentrations of urban growth.'),
  asgs('SUA', 'Significant Urban Areas', 'Significant Urban Areas: urban centres of 10,000+ people.'),
  asgs('DZN', 'Destination Zones', 'Destination Zones used for Census place-of-work journey-to-work data.'),
  asgs('IARE', 'Indigenous Areas', 'Indigenous Areas of the ABS Indigenous Structure.'),
  census('G01', 'Selected person characteristics'),
  census('G01', 'Selected person characteristics', 'SA1'),
  census('G07', 'Indigenous status by age and sex'),
  census('G15', 'Type of educational institution attending'),
  census('G16', 'Highest year of school completed'),
  census('G17', 'Total personal income (weekly)'),
  census('G18', 'Core activity need for assistance'),
  census('G23', 'Voluntary work for an organisation'),
  census('G33', 'Tenure and landlord type'),
  census('G34', 'Number of motor vehicles per dwelling'),
  census('G37', 'Tenure and landlord type by dwelling structure'),
  census('G40', 'Selected labour force, education and migration characteristics'),
  hosted('ABS_Socio_Economic_Indexes_for_Areas_SEIFA_by_2021_SA2', 'abs-seifa2021-sa2', 'SEIFA 2021 socio-economic indexes by SA2', 'Demographics', 'Socio-Economic Indexes for Areas (IRSD, IRSAD, IER, IEO scores, ranks and deciles) from the 2021 Census, by SA2.'),
  hosted('ABS_Socio_Economic_Indexes_for_Areas_SEIFA_by_2021_SAL', 'abs-seifa2021-sal', 'SEIFA 2021 socio-economic indexes by suburb', 'Demographics', 'Socio-Economic Indexes for Areas from the 2021 Census, by Suburb and Locality.'),
  hosted('ABS_ERP_2001_2023_SA2', 'abs-erp-2001-2023-sa2', 'Estimated resident population 2001-2023 by SA2', 'Demographics', 'ABS Regional Population: estimated resident population time series 2001 to 2023 by SA2.'),
  hosted('SA2_Regional_Population_2025', 'abs-regional-population-2025-sa2', 'Regional population 2025 by SA2', 'Demographics', 'ABS Regional Population: estimated resident population, change and density by SA2 (2025 release).'),
  hosted('ERP_Age_Sex_2025_SA2_2021', 'abs-erp-age-sex-2025-sa2', 'Population by age and sex 2025 by SA2', 'Demographics', 'ABS Regional population by age and sex, by SA2 (2025 release).'),
  hosted('SA2_PopProj_2232_wide', 'abs-population-projections-2022-2032-sa2', 'Population projections 2022-2032 by SA2', 'Demographics', 'ABS population projections 2022 to 2032 by SA2.'),
  hosted('CABEE_2025_SA2', 'abs-cabee-2025-sa2', 'Counts of Australian businesses 2025 by SA2', 'Economy', 'ABS Counts of Australian Businesses including Entries and Exits (CABEE), businesses by industry and employment size, by SA2.'),
  hosted('JIA_2022_23_SA2_2021', 'abs-jobs-in-australia-2022-23-sa2', 'Jobs in Australia 2022-23 by SA2', 'Economy', 'ABS Jobs in Australia: number of jobs, employee income by SA2, 2022-23.'),
  hosted('Personal_Income_in_Australia_2022_23_SA2_2021', 'abs-personal-income-2022-23-sa2', 'Personal income 2022-23 by SA2', 'Demographics', 'ABS Personal Income in Australia: earners, median and mean income by source, by SA2, 2022-23.'),
  hosted('SA2_income_DbR_Nov25', 'abs-dbr-income-sa2', 'Data by Region: income by SA2', 'Demographics', 'ABS Data by Region: income including government allowances, by SA2 (Nov 2025).'),
  hosted('SA2_hlth_disab_DbR_Nov25', 'abs-dbr-health-disability-sa2', 'Data by Region: health and disability by SA2', 'Health', 'ABS Data by Region: health and disability indicators by SA2 (Nov 2025).'),
  hosted('SA2_edu_emp_DbR_Nov25', 'abs-dbr-education-employment-sa2', 'Data by Region: education and employment by SA2', 'Education', 'ABS Data by Region: education and employment indicators by SA2 (Nov 2025).'),
  hosted('SA2_fam_com_DbR_Nov25', 'abs-dbr-family-community-sa2', 'Data by Region: family and community by SA2', 'Demographics', 'ABS Data by Region: family and community indicators by SA2 (Nov 2025).'),
  hosted('SA2_pop_ppl_DbR_Nov25', 'abs-dbr-population-people-sa2', 'Data by Region: population and people by SA2', 'Demographics', 'ABS Data by Region: population and people indicators by SA2 (Nov 2025).'),
  hosted('SA2_bornos_DbR_Nov25', 'abs-dbr-born-overseas-sa2', 'Data by Region: persons born overseas by SA2', 'Demographics', 'ABS Data by Region: persons born overseas by SA2 (Nov 2025).'),
  hosted('SA2_econ_ind_DbR_Nov25_gdb', 'abs-dbr-economy-industry-sa2', 'Data by Region: economy and industry by SA2', 'Economy', 'ABS Data by Region: economy and industry indicators by SA2 (Nov 2025).'),
  hosted('SA2_land_env_DbR_Nov25', 'abs-dbr-land-environment-sa2', 'Data by Region: land and environment by SA2', 'Environment', 'ABS Data by Region: land and environment indicators by SA2 (Nov 2025).'),
  hosted('SA2_ATSI_ppl_DbR_Nov25', 'abs-dbr-aboriginal-torres-strait-islander-sa2', 'Data by Region: Aboriginal and Torres Strait Islander peoples by SA2', 'Demographics', 'ABS Data by Region: Aboriginal and Torres Strait Islander peoples by SA2 (Nov 2025).'),
  hosted('SA2_IHAD_2021', 'abs-ihad-2021-sa2', 'Index of Household Advantage and Disadvantage 2021 by SA2', 'Demographics', 'ABS Index of Household Advantage and Disadvantage (IHAD), 2021 Census, by SA2.'),
  hosted('HHRI_2021_SA2_THEMES_AND_INDICES_QUINTILES_2023_NOV', 'abs-hhri-2021-sa2', 'Heat Health Risk Index by SA2', 'Hazards', 'Heat health risk index themes and indices (quintiles) by SA2, 2021.'),
];

const DAA_LAYERS: Cur[] = [
  daa('National_Pollutant_Inventory', 'daa-national-pollutant-inventory', 'National Pollutant Inventory facilities', 'Environment', 'Facilities reporting emissions to the National Pollutant Inventory.'),
  daa('Groundwater_Bores', 'daa-groundwater-bores', 'Groundwater bores (National Groundwater Information System)', 'Water and Marine', 'Bureau of Meteorology National Groundwater Information System bores.'),
  daa('Monitoring_Sites_Water_Course_Level', 'daa-water-course-level-sites', 'Water course level monitoring sites', 'Water and Marine', 'Bureau of Meteorology Water Data Online stream level monitoring sites.'),
  daa('Monitoring_Sites_Water_Course_Discharge', 'daa-water-course-discharge-sites', 'Water course discharge monitoring sites', 'Water and Marine', 'Bureau of Meteorology Water Data Online stream discharge monitoring sites.'),
  daa('Monitoring_Sites_Rainfall', 'daa-rainfall-sites', 'Rainfall monitoring sites', 'Water and Marine', 'Bureau of Meteorology Water Data Online rainfall monitoring sites.'),
  daa('Monitoring_Sites_Storage_Level', 'daa-storage-level-sites', 'Water storage level monitoring sites', 'Water and Marine', 'Bureau of Meteorology Water Data Online storage level sites.'),
  daa('Monitoring_Sites_Water_Temperature', 'daa-water-temperature-sites', 'Water temperature monitoring sites', 'Water and Marine', 'Bureau of Meteorology Water Data Online water temperature sites.'),
  daa('Monitoring_Sites_Turbidity', 'daa-turbidity-sites', 'Turbidity monitoring sites', 'Water and Marine', 'Bureau of Meteorology Water Data Online turbidity sites.'),
  daa('Tide_gauge_locations_with_url', 'daa-tide-gauges', 'Tide gauge locations', 'Water and Marine', 'Australian tide gauge locations with links to data.'),
  daa('Major_Maritime_Ports_vw', 'daa-major-maritime-ports', 'Major maritime ports', 'Transport', 'Geoscience Australia major maritime ports.'),
  daa('Railway_Lines_vw', 'daa-railway-lines', 'Railway lines (national)', 'Transport', 'Geoscience Australia national railway lines.'),
  daa('Railway_Sidings_Source_view', 'daa-railway-sidings', 'Railway sidings (national)', 'Transport', 'Geoscience Australia national railway sidings.'),
  daa('Tram_Lines_vw', 'daa-tram-lines', 'Tram and light rail lines (national)', 'Transport', 'Geoscience Australia national tram/light rail lines.'),
  daa('National_Roads', 'daa-national-roads', 'National roads', 'Transport', 'Geoscience Australia national roads dataset.', true),
  daa('Broadcast_Licence_Areas', 'daa-broadcast-licence-areas', 'Broadcast licence areas', 'Infrastructure', 'ACMA broadcasting licence areas (radio and TV).'),
  daa('Built_Up_Areas', 'daa-built-up-areas', 'Built up areas', 'Property and Planning', 'Geoscience Australia built-up areas.'),
  daa('DEA_Coastlines_rates_of_coastal_change_view_', 'daa-dea-coastlines-rates-of-change', 'DEA Coastlines: rates of coastal change', 'Hazards', 'Digital Earth Australia Coastlines: rates of shoreline change derived from satellite imagery since 1988.'),
  daa('DEA_Coastlines_coastal_change_hotspots_view', 'daa-dea-coastlines-hotspots', 'DEA Coastlines: coastal change hotspots', 'Hazards', 'Digital Earth Australia Coastlines: coastal change hotspots.'),
  daa('DEA_Coastlines_annual_shorelines_view_2', 'daa-dea-coastlines-annual-shorelines', 'DEA Coastlines: annual shorelines', 'Water and Marine', 'Digital Earth Australia Coastlines: annual shoreline positions since 1988.', true),
  daa('Probabilistic_Tsunami_Hazard_Assessment_2018', 'daa-tsunami-hazard-2018', 'Probabilistic tsunami hazard assessment 2018', 'Hazards', 'Geoscience Australia 2018 Australian Probabilistic Tsunami Hazard Assessment offshore points.'),
  daa('Domestic_Earthquake_Significance', 'daa-earthquakes-significance', 'Earthquakes (domestic, significance)', 'Hazards', 'Geoscience Australia catalogue of Australian earthquakes with significance.'),
  daa('Neotectonic_Features_new', 'daa-neotectonic-features', 'Neotectonic features', 'Geoscience', 'Geoscience Australia neotectonic features (young faults and scarps).'),
  daa('Australian_Weather_Station_Return_Periods', 'daa-weather-station-return-periods', 'Weather station extreme return periods', 'Hazards', 'Bureau of Meteorology weather stations with extreme value return periods.'),
  daa('Australian_Operating_Mines_2024_2', 'daa-operating-mines-2024', 'Australian operating mines 2024', 'Geoscience', 'Geoscience Australia operating mines.'),
  daa('Processing_Plants', 'daa-processing-plants', 'Mineral processing plants', 'Geoscience', 'Geoscience Australia mineral processing plants.'),
  daa('Taxation_Statistics_23_24', 'daa-ato-taxation-statistics-2023-24', 'ATO taxation statistics 2023-24 by postcode', 'Economy', 'Australian Taxation Office individual taxation statistics by postcode, 2023-24.'),
  daa('Social_Security_recipients_for_SA2_from_2016_to_present', 'daa-dss-social-security-recipients-sa2', 'Social security recipients by SA2', 'Demographics', 'Department of Social Services payment recipients by SA2 since 2016.'),
  daa('DSS_Payments_by_LGA_June_2024', 'daa-dss-payments-lga-2024', 'DSS payments by LGA (June 2024)', 'Demographics', 'Department of Social Services payment recipients by local government area, June 2024.'),
  daa('abcb_climate_zone_map', 'daa-abcb-climate-zones', 'Building climate zones (NCC)', 'Property and Planning', 'Australian Building Codes Board National Construction Code climate zones.'),
  daa('AHGF_Waterbodies', 'daa-ahgf-waterbodies', 'Waterbodies (Australian Hydrological Geospatial Fabric)', 'Water and Marine', 'Bureau of Meteorology Geofabric waterbodies.'),
  daa('Geofabric_Hydrology_Reporting_Catchments', 'daa-geofabric-reporting-catchments', 'Hydrology reporting catchments (Geofabric)', 'Water and Marine', 'Bureau of Meteorology Geofabric hydrology reporting catchments.'),
  daa('Federal_Electoral_Boundaries_2025', 'daa-federal-electoral-boundaries-2025', 'Federal electoral boundaries 2025', 'Boundaries', 'Australian Electoral Commission federal electoral division boundaries (2025).'),
  daa('Town_Point', 'daa-town-points', 'Towns and localities (points)', 'Boundaries', 'Geoscience Australia town and locality points.'),
  daa('national_address_points', 'daa-national-address-points', 'National address points', 'Property and Planning', 'Geoscape/Geoscience national address points (G-NAF derived).', true),
  daa('threatenedSpp_refined_distributions_SNES', 'daa-threatened-species-snes', 'Threatened species distributions (SNES)', 'Environment', 'DCCEEW Species of National Environmental Significance refined distributions.', true),
];

async function expand(list: Cur[], source: (c: Cur) => string): Promise<ArcSpec[]> {
  const out: ArcSpec[] = [];
  for (const c of list) {
    try {
      const j = await getJson(`${c.svc}?f=json`);
      const ls = ((j.layers ?? []) as any[]).filter((l) => !l.subLayerIds && (!l.geometryType || !/Table/.test(l.type ?? '')));
      // ASGS MapServers expose full, generalised (_GEN) and point (_PT) layers; keep the full polygons only.
      const pick = /\/ASGS2021\//.test(c.svc) ? ls.slice(0, 1) : ls;
      pick.forEach((l, i) =>
        out.push({
          slug: pick.length > 1 ? `${c.slug}-${i}` : c.slug,
          url: `${c.svc}/${l.id}`,
          source: source(c),
          title: pick.length > 1 ? `${c.title}: ${l.name}` : c.title,
          theme: c.theme,
          description: c.description,
          sourceUrl: `${c.svc}/${l.id}`,
          mode: c.remote ? 'remote' : 'auto',
          offsetDeg: 0.0001,
          tags: [source(c)],
        }),
      );
    } catch (err) {
      console.log('[qld] curated service failed', c.svc, String((err as Error).message).slice(0, 120));
    }
  }
  return out;
}

export const absSpecs = () => expand(ABS_LAYERS, () => 'Australian Bureau of Statistics');
export const daaSpecs = () => expand(DAA_LAYERS, () => 'Digital Atlas of Australia (Geoscience Australia)');
