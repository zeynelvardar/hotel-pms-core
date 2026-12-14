from rest_framework import serializers
from .models import RoomType, Room, RoomStatus


class RoomTypeSerializer(serializers.ModelSerializer):
    """
    Detailed CRUD serializer for room types.
    total_rooms_count is populated by the annotate() call at the queryset level.
    """
    total_rooms_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = RoomType
        fields = [
            "id",
            "name",
            "code",
            "base_price",
            "max_adults",
            "max_children",
            "description",
            "is_active",
            "total_rooms_count",
            "created_at",
            "updated_at",
        ]


class RoomSerializer(serializers.ModelSerializer):
    """
    Room listing and management serializer.
    Accepts a room_type ID on write and returns a detail object on read.
    """
    room_type_detail = RoomTypeSerializer(source="room_type", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)

    class Meta:
        model = Room
        fields = [
            "id",
            "room_number",
            "room_type",
            "room_type_detail",
            "floor",
            "status",
            "status_display",
            "is_active",
            "notes",
            "created_at",
            "updated_at",
        ]

    def validate_room_number(self, value: str) -> str:
        cleaned_value = value.strip().upper()
        if not cleaned_value:
            raise serializers.ValidationError("Room number cannot be empty.")
        return cleaned_value

class RoomStatusUpdateSerializer(serializers.ModelSerializer):
    """Serializer that only allows status changes for housekeeping operations."""
    class Meta:
        model = Room
        fields = ["status"]

    def validate_status(self, value):
        valid_statuses = [choice[0] for choice in RoomStatus.choices]
        if value not in valid_statuses:
            raise serializers.ValidationError("Invalid room status.")
        return value


class RoomRackSerializer(serializers.ModelSerializer):
    """
    Lightweight, combined serializer for the Room Rack (room plan) view.
    """
    room_type_code = serializers.CharField(source='room_type.code', read_only=True)
    active_reservation = serializers.SerializerMethodField()

    class Meta:
        model = Room
        fields = [
            'id', 
            'room_number', 
            'floor', 
            'status', 
            'room_type_code', 
            'active_reservation'
        ]

    def get_active_reservation(self, obj):
        # The view layer uses 'Prefetch(to_attr="relevant_reservations")', so we read
        # the in-memory data via obj.relevant_reservations without causing N+1 queries.
        reservations = getattr(obj, 'relevant_reservations', [])
        
        if not reservations:
            return None
            
        # Priority goes to the IN_HOUSE guest. If none, use the guest arriving today (RESERVED).
        active_res = next((r for r in reservations if r.status == "IN_HOUSE"), None)
        if not active_res:
            active_res = reservations[0] # Guest arriving today

        return {
            "id": active_res.id,
            "guest_name": f"{active_res.guest.first_name} {active_res.guest.last_name}",
            "status": active_res.status,
            "check_in_date": active_res.check_in_date,
            "check_out_date": active_res.check_out_date,
        }


    