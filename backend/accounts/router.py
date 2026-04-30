"""Auth session + état carte utilisateur (Django Ninja)."""

from __future__ import annotations

from django.contrib.auth import authenticate, login, logout
from django.contrib.auth.models import User
from django.middleware.csrf import get_token
from ninja import Router
from ninja.errors import HttpError
from ninja.security import django_auth
from pydantic import BaseModel

from accounts.models import UserMapState

router = Router(tags=["auth"])


class LoginIn(BaseModel):
    username: str
    password: str


class RegisterIn(BaseModel):
    username: str
    password: str


@router.get("/auth/whoami")
def auth_whoami(request):
    if not request.user.is_authenticated:
        raise HttpError(401, "Connexion requise")
    return {"username": request.user.username}


@router.get("/auth/csrf")
def auth_csrf(request):
    return {"csrfToken": get_token(request)}


@router.post("/auth/login")
def auth_login(request, body: LoginIn):
    user = authenticate(
        request, username=body.username.strip(), password=body.password
    )
    if user is None:
        raise HttpError(401, "Identifiants invalides")
    login(request, user)
    return {"ok": True, "username": user.username}


@router.post("/auth/logout")
def auth_logout(request):
    logout(request)
    return {"ok": True}


@router.post("/auth/register")
def auth_register(request, body: RegisterIn):
    u = body.username.strip()
    if not u:
        raise HttpError(400, "Nom d'utilisateur requis")
    if User.objects.filter(username=u).exists():
        raise HttpError(400, "Utilisateur déjà existant")
    if len(body.password) < 8:
        raise HttpError(400, "Mot de passe trop court (8 caractères minimum)")
    User.objects.create_user(username=u, password=body.password)
    return {"ok": True}


me_router = Router(tags=["me"], auth=django_auth)


class MapStateBody(BaseModel):
    payload: dict


@me_router.get("/map-state")
def map_state_get(request):
    o, _ = UserMapState.objects.get_or_create(
        user=request.user,
        defaults={"payload": {}},
    )
    return o.payload


@me_router.patch("/map-state")
def map_state_patch(request, body: MapStateBody):
    o, _ = UserMapState.objects.get_or_create(
        user=request.user,
        defaults={"payload": {}},
    )
    o.payload = body.payload
    o.save(update_fields=["payload", "updated_at"])
    return o.payload
