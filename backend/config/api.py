from ninja import NinjaAPI

from accounts.router import me_router, router as auth_router
from ee_api.router import map_public_router, map_router

api = NinjaAPI(
    title="Earth Engine Carte",
)

api.add_router("", map_public_router)
api.add_router("", map_router)
api.add_router("", auth_router)
api.add_router("/me", me_router)
