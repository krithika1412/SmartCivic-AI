from dataclasses import dataclass
from typing import Dict, List


@dataclass(frozen=True)
class CategoryDefinition:
    name: str
    subcategories: List[str]
    department_code: str
    legacy_db_category: str


CIVIC_TAXONOMY: Dict[str, CategoryDefinition] = {
    "Roads and potholes": CategoryDefinition(
        name="Roads and potholes",
        subcategories=[
            "Deep pothole",
            "Asphalt crack or cave-in",
            "Damaged footpath or sidewalk",
            "Uneven speed breaker or manhole level",
            "Unpaved or waterlogged road",
        ],
        department_code="DEPT-ROADS",
        legacy_db_category="Roads & Traffic",
    ),
    "Streetlights": CategoryDefinition(
        name="Streetlights",
        subcategories=[
            "Streetlight completely out",
            "Flickering or dim street lamp",
            "Daytime burning streetlight",
            "Damaged streetlight pole",
            "Timer or sensor malfunction",
        ],
        department_code="DEPT-LIGHT",
        legacy_db_category="Street Lighting",
    ),
    "Water supply": CategoryDefinition(
        name="Water supply",
        subcategories=[
            "Drinking water pipe leakage",
            "No water supply",
            "Low water pressure",
            "Contaminated or muddy tap water",
            "Broken public water valve or hydrant",
        ],
        department_code="DEPT-WATER",
        legacy_db_category="Water Supply",
    ),
    "Drainage and sewage": CategoryDefinition(
        name="Drainage and sewage",
        subcategories=[
            "Blocked stormwater drain",
            "Overflowing sewage manhole",
            "Missing or broken manhole cover",
            "Foul sewage backup in street",
            "Waterlogging due to clogged culvert",
        ],
        department_code="DEPT-WASTE",
        legacy_db_category="Sanitation & Waste",
    ),
    "Garbage and waste management": CategoryDefinition(
        name="Garbage and waste management",
        subcategories=[
            "Missed door-to-door garbage collection",
            "Overflowing public dustbin",
            "Illegal dumping of debris or waste",
            "Uncollected biomedical or hazardous waste",
            "Dead animal removal required",
        ],
        department_code="DEPT-WASTE",
        legacy_db_category="Sanitation & Waste",
    ),
    "Electricity-related public infrastructure": CategoryDefinition(
        name="Electricity-related public infrastructure",
        subcategories=[
            "Dangling or exposed live power cable",
            "Sparking transformer or feeder box",
            "Leaning or fallen electric utility pole",
            "Open junction box hazard",
            "Public area power outage",
        ],
        department_code="DEPT-LIGHT",
        legacy_db_category="Street Lighting",
    ),
    "Public safety hazards": CategoryDefinition(
        name="Public safety hazards",
        subcategories=[
            "Open excavation or unbarricaded pit",
            "Collapsing retaining wall or structure",
            "Broken safety railing or bridge barrier",
            "Slippery oil or chemical spill on road",
            "Stray aggressive hazard or unsafe dark alley",
        ],
        department_code="DEPT-PWD",
        legacy_db_category="Roads & Traffic",
    ),
    "Traffic and road obstructions": CategoryDefinition(
        name="Traffic and road obstructions",
        subcategories=[
            "Malfunctioning traffic signal",
            "Missing or damaged road signage",
            "Illegal road encroachment or blockage",
            "Faded pedestrian zebra crossing",
            "Abandoned vehicle obstructing lane",
        ],
        department_code="DEPT-ROADS",
        legacy_db_category="Roads & Traffic",
    ),
    "Public property damage": CategoryDefinition(
        name="Public property damage",
        subcategories=[
            "Vandalized bus shelter or signage",
            "Damaged public toilet or kiosk",
            "Broken municipal fencing or gate",
            "Graffiti or defaced civic wall",
            "Damaged community center fixture",
        ],
        department_code="DEPT-PWD",
        legacy_db_category="Roads & Traffic",
    ),
    "Parks and public spaces": CategoryDefinition(
        name="Parks and public spaces",
        subcategories=[
            "Fallen tree or overhanging dangerous branch",
            "Broken park bench or play equipment",
            "Overgrown weeds and unmowed lawn",
            "Broken park walkway or fountain",
            "Park lighting or gate maintenance",
        ],
        department_code="DEPT-ENV",
        legacy_db_category="Parks & Trees",
    ),
    "Pollution": CategoryDefinition(
        name="Pollution",
        subcategories=[
            "Air pollution",
            "Water pollution",
            "Noise pollution",
        ],
        department_code="DEPT-ENV",
        legacy_db_category="Parks & Trees",
    ),
    "Other civic issues": CategoryDefinition(
        name="Other civic issues",
        subcategories=[
            "General municipal inquiry",
            "Unclassified multi-department issue",
            "Municipal service documentation request",
        ],
        department_code="DEPT-PWD",
        legacy_db_category="Roads & Traffic",
    ),
}

MAIN_CATEGORIES: List[str] = list(CIVIC_TAXONOMY.keys())
UNKNOWN_FALLBACK_CATEGORY = "Other civic issues"
UNKNOWN_FALLBACK_SUBCATEGORY = "Unclassified multi-department issue"
